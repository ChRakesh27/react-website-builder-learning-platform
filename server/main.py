from fastapi import FastAPI, File, Form, HTTPException, Header, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
import os
import re
import json
import base64
from pathlib import Path
import uvicorn

def get_owner_id_from_token(token: str) -> str | None:
    if not token:
        return None
    try:
        # Verify the token against Supabase auth and extract the user's ID
        response = supabase.auth.get_user(token)
        if response and response.user:
            return response.user.id
        return None
    except Exception as e:
        print(f"[auth] failed to decode token: {e}")
        return None

try:
    from .agent import agent
    from .database import create_employee, get_employee, get_employees, ctx_owner_id, ctx_access_token, supabase
    from .knowledge_base import (
        extract_text_from_bytes,
        scrape_url,
        ingest_knowledge_content,
        search_knowledge_base,
        list_knowledge_documents,
        delete_knowledge_document,
    )
except ImportError:
    from agent import agent
    from database import create_employee, get_employee, get_employees, ctx_owner_id, ctx_access_token, supabase
    from knowledge_base import (
        extract_text_from_bytes,
        scrape_url,
        ingest_knowledge_content,
        search_knowledge_base,
        list_knowledge_documents,
        delete_knowledge_document,
    )

app = FastAPI()

# Allow CORS for local development and frontend origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

DIST_DIR = Path(__file__).resolve().parent.parent / "dist"
INDEX_FILE = DIST_DIR / "index.html"

class ChatRequest(BaseModel):
    message: str
    owner_id: str | None = None
    access_token: str | None = None
    history: list[dict[str, str]] = Field(default_factory=list)

class ChatResponse(BaseModel):
    reply: str


def _extract_employee_ref(message: str) -> str | None:
    """Extract a likely employee lookup value from a chat message."""
    text = message.strip()

    patterns = [
        r"(?:get|show|find|fetch|open|view)\s+(?:employee|employees)\s*[:=]\s*([^\n,]+)",
        r"(?:employee|employee name|name)\s*[:=]\s*([^\n,]+)",
        r"(?:email)\s*[:=]\s*([^\n,]+)",
    ]

    for pattern in patterns:
        match = re.search(pattern, text, re.IGNORECASE)
        if match:
            return match.group(1).strip()

    return None


def _is_employee_count_request(message: str) -> bool:
    """Return True when a message asks for the employee list or count."""
    text = message.strip().lower()

    count_phrases = (
        "total employees",
        "how many employees",
        "number of employees",
        "list employees",
        "show employees",
        "employees are there",
        "how many employess",
        "how many employee",
        "employee count",
        "employee list",
    )
    if any(phrase in text for phrase in count_phrases):
        return True

    # Catch small typos like "employess" or "emploees" after a count-style question.
    if re.search(r"\b(how many|number of|count of|list|show)\b.*\bempl\w*\b", text):
        return True

    return False

@app.post("/api/chat", response_model=ChatResponse)
async def chat_endpoint(request: ChatRequest):
    if request.access_token:
        extracted_owner_id = get_owner_id_from_token(request.access_token)
        if extracted_owner_id:
            request.owner_id = extracted_owner_id

    print("[chat] incoming request:", {
        "message": request.message,
        "owner_id": request.owner_id,
        "has_access_token": bool(request.access_token),
        "history_count": len(request.history),
    })

    normalized_message = request.message.strip().lower()

    if any(
        phrase in normalized_message
        for phrase in (
            "get employee",
            "show employee",
            "find employee",
            "fetch employee",
            "view employee",
            "employee details",
            "employee detail",
        )
    ):
        try:
            employee_ref = _extract_employee_ref(request.message)
            if not employee_ref and request.message.strip().isdigit():
                employee_ref = request.message.strip()

            if not employee_ref:
                return ChatResponse(
                    reply=(
                        "Please provide an employee id, name, or email. "
                        "Example: get employee 12 or get employee name: Pooja"
                    )
                )

            employee = get_employee(
                employee_ref,
                owner_id=request.owner_id,
                access_token=request.access_token,
            )
            if not employee:
                return ChatResponse(reply=f"No employee found for: {employee_ref}")

            reply_lines = [
                f"Employee: {employee.get('name', 'Unknown')}",
                f"Role: {employee.get('role') or '-'}",
                f"Email: {employee.get('email') or '-'}",
                f"Phone: {employee.get('phone') or '-'}",
            ]
            return ChatResponse(reply="\n".join(reply_lines))
        except Exception as exc:
            print("[chat] employee lookup failed:", repr(exc))
            return ChatResponse(reply=f"Failed to fetch employee: {exc}")

    if normalized_message.startswith("create employee") or normalized_message.startswith("create the employee"):
        try:
            if not request.owner_id:
                print("[chat] employee create blocked: missing owner_id")
                return ChatResponse(reply="Please sign in first so I can save the employee under your workspace.")

            name_match = re.search(r"(?:name|employee name)\s*[:=]\s*([^,]+)", request.message, re.IGNORECASE)
            email_match = re.search(r"email\s*[:=]\s*([^,]+)", request.message, re.IGNORECASE)
            role_match = re.search(r"role\s*[:=]\s*([^,]+)", request.message, re.IGNORECASE)

            print("[chat] parsed employee fields:", {
                "name": name_match.group(1).strip() if name_match else None,
                "email": email_match.group(1).strip() if email_match else None,
                "role": role_match.group(1).strip() if role_match else None,
            })

            if not name_match:
                return ChatResponse(reply="Please provide the employee name, email, and role in the format: name: Pooja, email: pooja@gmail.com, role: Web Developer")

            created = create_employee(
                name=name_match.group(1).strip(),
                owner_id=request.owner_id,
                email=email_match.group(1).strip() if email_match else None,
                role=role_match.group(1).strip() if role_match else None,
                access_token=request.access_token,
            )
            print("[chat] employee created:", created)
            return ChatResponse(reply=f"Employee created: {created.get('name', 'Unknown')}")
        except Exception as exc:
            print("[chat] employee create failed:", repr(exc))
            return ChatResponse(reply=f"Failed to create employee: {exc}")

    if _is_employee_count_request(request.message):
        try:
            employees = get_employees(
                request.owner_id,
                access_token=request.access_token,
            )
            count = len(employees)
            print("[chat] employee count:", count)
            if count == 0:
                return ChatResponse(reply="There are currently no employees.")

            names = []
            for employee in employees[:10]:
                label = employee.get("name") or employee.get("email") or "Unnamed employee"
                names.append(f"- {label}")

            suffix = "" if count <= 10 else f"\n- ...and {count - 10} more"
            return ChatResponse(reply=f"There are {count} employee(s).\n" + "\n".join(names) + suffix)
        except Exception as exc:
            print("[chat] employee count failed:", repr(exc))
            return ChatResponse(reply=f"Failed to fetch employees: {exc}")

    history_lines = []
    for item in request.history[-5:]:
        role = item.get("role", "user").strip().lower()
        content = item.get("content", "").strip()
        if content:
            history_lines.append(f"{role}: {content}")

    prompt = request.message
    if history_lines:
        prompt = (
            "Use the recent conversation context below to answer the current message.\n"
            f"Conversation context:\n" + "\n".join(history_lines)
            + f"\n\nCurrent user message: {request.message}"
        )

    system_notes = []
    if request.owner_id:
        system_notes.append(f"The current user's owner_id is '{request.owner_id}'. You MUST pass this exactly as owner_id to any tool that requires it.")
    if request.access_token:
        system_notes.append(f"The current user's access_token is '{request.access_token}'. You MUST pass this exactly as access_token to any tool that requires it.")
    if system_notes:
        prompt += "\n\n[System Note: " + " ".join(system_notes) + "]"

    try:
        # Set context variables for the agent's database calls
        token_a = ctx_owner_id.set(request.owner_id)
        token_b = ctx_access_token.set(request.access_token)
        
        print("[chat] agent prompt:", prompt)
        result = await agent.run(prompt)
        reply = getattr(result, "output", None)
        print("[chat] agent result:", result)
        
        # Reset context variables
        ctx_owner_id.reset(token_a)
        ctx_access_token.reset(token_b)
        
        if reply is None:
            raise RuntimeError("AI agent returned no output")
        return ChatResponse(reply=str(reply))
    except Exception as exc:
        print("[chat] agent failed:", repr(exc))
        return ChatResponse(reply=f"AI error: {exc}")

@app.get("/health")
def health_check():
    return {"status": "ok"}


# --- Knowledge Base & Vector Search Endpoints ---
class KbTextRequest(BaseModel):
    title: str
    content: str
    source_type: str = "text"
    source_name: str | None = None
    owner_id: str | None = None
    access_token: str | None = None
    save_to_db: bool = True


class KbUrlRequest(BaseModel):
    url: str
    title: str | None = None
    owner_id: str | None = None
    access_token: str | None = None
    save_to_db: bool = True


class KbSearchRequest(BaseModel):
    query: str
    top_k: int = 6
    owner_id: str | None = None
    access_token: str | None = None


def _resolve_kb_auth(owner_id: str | None, access_token: str | None, auth_header: str | None = None):
    token = access_token
    if not token and auth_header and auth_header.lower().startswith("bearer "):
        token = auth_header.split(" ", 1)[1].strip()
    resolved_owner = owner_id
    if token and not resolved_owner:
        resolved_owner = get_owner_id_from_token(token)
    return resolved_owner, token


@app.post("/api/kb/ingest-file")
async def kb_ingest_file(
    file: UploadFile = File(...),
    title: str | None = Form(None),
    owner_id: str | None = Form(None),
    access_token: str | None = Form(None),
    save_to_db: bool = Form(True),
    authorization: str | None = Header(None),
):
    resolved_owner, token = _resolve_kb_auth(owner_id, access_token, authorization)
    raw_bytes = await file.read()
    filename = file.filename or "uploaded_file.txt"
    try:
        text, source_type, meta = extract_text_from_bytes(raw_bytes, filename)
        result = await ingest_knowledge_content(
            title=(title or filename).strip(),
            content=text,
            source_type=source_type,
            source_name=filename,
            metadata=meta,
            owner_id=resolved_owner,
            access_token=token,
            save_to_db=save_to_db,
        )
        return {"ok": True, **result}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        print("[kb] ingest-file error:", repr(exc))
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/kb/ingest-text")
async def kb_ingest_text(request: KbTextRequest, authorization: str | None = Header(None)):
    resolved_owner, token = _resolve_kb_auth(request.owner_id, request.access_token, authorization)
    try:
        result = await ingest_knowledge_content(
            title=request.title.strip() or "Untitled Note",
            content=request.content,
            source_type=request.source_type or "text",
            source_name=request.source_name or request.title,
            owner_id=resolved_owner,
            access_token=token,
            save_to_db=request.save_to_db,
        )
        return {"ok": True, **result}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        print("[kb] ingest-text error:", repr(exc))
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/kb/ingest-url")
async def kb_ingest_url(request: KbUrlRequest, authorization: str | None = Header(None)):
    resolved_owner, token = _resolve_kb_auth(request.owner_id, request.access_token, authorization)
    url = request.url.strip()
    if not url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="URL must start with http:// or https://")
    try:
        text, source_type, meta = await scrape_url(url)
        doc_title = (request.title or meta.get("page_title") or url).strip()
        result = await ingest_knowledge_content(
            title=doc_title,
            content=text,
            source_type=source_type,
            source_name=url,
            metadata=meta,
            owner_id=resolved_owner,
            access_token=token,
            save_to_db=request.save_to_db,
        )
        return {"ok": True, **result}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        print("[kb] ingest-url error:", repr(exc))
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/kb/search")
async def kb_search(request: KbSearchRequest, authorization: str | None = Header(None)):
    resolved_owner, token = _resolve_kb_auth(request.owner_id, request.access_token, authorization)
    try:
        matches = await search_knowledge_base(
            request.query,
            top_k=request.top_k,
            owner_id=resolved_owner,
            access_token=token,
        )
        return {"ok": True, "matches": matches}
    except Exception as exc:
        print("[kb] search error:", repr(exc))
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/kb/documents")
async def kb_list_documents(
    owner_id: str | None = None,
    authorization: str | None = Header(None),
):
    resolved_owner, token = _resolve_kb_auth(owner_id, None, authorization)
    try:
        docs = list_knowledge_documents(owner_id=resolved_owner, access_token=token)
        return {"ok": True, "documents": docs}
    except Exception as exc:
        print("[kb] list error:", repr(exc))
        raise HTTPException(status_code=500, detail=str(exc))


@app.delete("/api/kb/documents/{document_id}")
async def kb_delete_document(document_id: str, authorization: str | None = Header(None)):
    _, token = _resolve_kb_auth(None, None, authorization)
    try:
        delete_knowledge_document(document_id, access_token=token)
        return {"ok": True}
    except Exception as exc:
        print("[kb] delete error:", repr(exc))
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/{path:path}")
def serve_frontend(path: str):
    """Serve Vite output and fall back to index.html for React routes."""
    if not INDEX_FILE.is_file():
        return {"error": "Frontend build not found"}

    requested_file = (DIST_DIR / path).resolve()
    try:
        requested_file.relative_to(DIST_DIR)
    except ValueError:
        return FileResponse(INDEX_FILE)

    if requested_file.is_file():
        return FileResponse(requested_file)
    return FileResponse(INDEX_FILE)

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app_path = "server.main:app" if __package__ else "main:app"
    uvicorn.run(app_path, host="0.0.0.0", port=port, reload=True)
