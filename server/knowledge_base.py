import csv
import hashlib
import io
import math
import os
import re
import xml.etree.ElementTree as ET
import zipfile
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import openpyxl
from bs4 import BeautifulSoup
from PyPDF2 import PdfReader

try:
    from .database import create_supabase_client, _is_uuid
except ImportError:
    from database import create_supabase_client, _is_uuid

EMBEDDING_DIM = 1536


def detect_source_type(filename: str) -> str:
    ext = os.path.splitext(filename or "")[1].lower()
    if ext == ".docx":
        return "docx"
    if ext == ".pdf":
        return "pdf"
    if ext in (".xlsx", ".xlsm", ".xltx", ".xltm"):
        return "excel"
    if ext in (".csv", ".tsv"):
        return "csv"
    if ext in (".html", ".htm"):
        return "web"
    return "text"


def extract_text_from_pdf(data: bytes) -> tuple[str, dict[str, Any]]:
    reader = PdfReader(io.BytesIO(data))
    pages = []
    for idx, page in enumerate(reader.pages, start=1):
        txt = (page.extract_text() or "").strip()
        if txt:
            pages.append(f"[Page {idx}]\n{txt}")
    full_text = "\n\n".join(pages).strip()
    return full_text, {"page_count": len(reader.pages)}


def extract_text_from_excel(data: bytes) -> tuple[str, dict[str, Any]]:
    wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    sections = []
    sheet_names = list(wb.sheetnames)
    total_rows = 0

    for sheet_name in sheet_names:
        ws = wb[sheet_name]
        rows_text = []
        headers = None
        for row_idx, row in enumerate(ws.iter_rows(values_only=True)):
            cells = ["" if c is None else str(c).strip() for c in row]
            if not any(cells):
                continue
            total_rows += 1
            if headers is None and row_idx == 0:
                headers = cells
                rows_text.append("Headers: " + " | ".join(cells))
            elif headers and len(headers) == len(cells):
                pairs = [
                    f"{h}: {v}"
                    for h, v in zip(headers, cells)
                    if v != ""
                ]
                if pairs:
                    rows_text.append(" | ".join(pairs))
            else:
                rows_text.append(" | ".join(c for c in cells if c != ""))

        if rows_text:
            sections.append(f"[Sheet: {sheet_name}]\n" + "\n".join(rows_text))

    wb.close()
    return "\n\n".join(sections).strip(), {
        "sheets": sheet_names,
        "total_rows": total_rows,
    }


def extract_text_from_csv(data: bytes, delimiter: str = ",") -> tuple[str, dict[str, Any]]:
    decoded = data.decode("utf-8", errors="replace")
    reader = csv.reader(io.StringIO(decoded), delimiter=delimiter)
    rows = list(reader)
    if not rows:
        return "", {"total_rows": 0}

    headers = [h.strip() for h in rows[0]]
    lines = ["Headers: " + " | ".join(headers)]
    for row in rows[1:]:
        if not any(c.strip() for c in row):
            continue
        if len(headers) == len(row):
            pairs = [f"{h}: {v.strip()}" for h, v in zip(headers, row) if v.strip()]
            if pairs:
                lines.append(" | ".join(pairs))
        else:
            lines.append(" | ".join(c.strip() for c in row if c.strip()))

    return "\n".join(lines).strip(), {"total_rows": len(rows)}


def extract_text_from_docx(data: bytes) -> tuple[str, dict[str, Any]]:
    """Extract paragraphs and tables from a .docx archive using stdlib zipfile + XML."""
    sections: list[str] = []
    paragraph_count = 0
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        if "word/document.xml" not in zf.namelist():
            raise ValueError("Invalid DOCX file: missing word/document.xml")
        xml_bytes = zf.read("word/document.xml")

    root = ET.fromstring(xml_bytes)
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    body = root.find("w:body", ns)
    if body is None:
        return "", {"paragraph_count": 0}

    for child in body:
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            texts = [t.text for t in child.findall(".//w:t", ns) if t.text]
            line = "".join(texts).strip()
            if line:
                sections.append(line)
                paragraph_count += 1
        elif tag == "tbl":
            for row in child.findall(".//w:tr", ns):
                cells = []
                for cell in row.findall(".//w:tc", ns):
                    cell_txt = "".join(t.text for t in cell.findall(".//w:t", ns) if t.text).strip()
                    if cell_txt:
                        cells.append(cell_txt)
                if cells:
                    sections.append(" | ".join(cells))

    return "\n\n".join(sections).strip(), {"paragraph_count": paragraph_count}


def extract_text_from_bytes(data: bytes, filename: str) -> tuple[str, str, dict[str, Any]]:
    source_type = detect_source_type(filename)
    if source_type == "docx":
        text, meta = extract_text_from_docx(data)
    elif source_type == "pdf":
        text, meta = extract_text_from_pdf(data)
    elif source_type == "excel":
        text, meta = extract_text_from_excel(data)
    elif source_type == "csv":
        delim = "\t" if filename.lower().endswith(".tsv") else ","
        text, meta = extract_text_from_csv(data, delimiter=delim)
    elif source_type == "web":
        html = data.decode("utf-8", errors="replace")
        text, meta = extract_text_from_html(html)
    else:
        text = data.decode("utf-8", errors="replace").strip()
        meta = {"char_count": len(text)}

    meta["file_size"] = len(data)
    return text, source_type, meta


def extract_text_from_html(html: str, url: str | None = None) -> tuple[str, dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    title = soup.title.string.strip() if soup.title and soup.title.string else ""

    for tag in soup(["script", "style", "noscript", "svg", "iframe"]):
        tag.decompose()

    lines = []
    for elem in soup.find_all(["h1", "h2", "h3", "h4", "p", "li", "td", "th", "pre", "blockquote"]):
        txt = re.sub(r"\s+", " ", elem.get_text(" ", strip=True)).strip()
        if txt and len(txt) > 1:
            if elem.name in ("h1", "h2", "h3"):
                lines.append(f"\n## {txt}")
            else:
                lines.append(txt)

    if not lines:
        raw = soup.get_text("\n", strip=True)
        lines = [re.sub(r"\s+", " ", l).strip() for l in raw.splitlines() if l.strip()]

    # Deduplicate consecutive identical lines
    deduped = []
    for line in lines:
        if not deduped or deduped[-1] != line:
            deduped.append(line)

    meta: dict[str, Any] = {"page_title": title}
    if url:
        meta["url"] = url
    return "\n".join(deduped).strip(), meta


def _parse_google_workspace_url(url: str) -> dict[str, str] | None:
    """Detect Google Docs, Sheets, Slides, or Drive file URLs and return export info."""
    parsed = urlparse(url.strip())
    host = (parsed.netloc or "").lower()
    path = parsed.path or ""

    if host == "docs.google.com":
        doc_match = re.search(r"/document/d/([a-zA-Z0-9_-]+)", path)
        if doc_match:
            doc_id = doc_match.group(1)
            return {
                "kind": "google_doc",
                "id": doc_id,
                "export_url": f"https://docs.google.com/document/d/{doc_id}/export?format=txt",
                "default_title": f"Google Doc ({doc_id[:8]})",
            }

        sheet_match = re.search(r"/spreadsheets/d/([a-zA-Z0-9_-]+)", path)
        if sheet_match:
            sheet_id = sheet_match.group(1)
            qs = parse_qs(parsed.query)
            gid = (qs.get("gid") or [None])[0]
            if not gid and parsed.fragment:
                frag_match = re.search(r"gid=(\d+)", parsed.fragment)
                if frag_match:
                    gid = frag_match.group(1)
            export_url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv"
            if gid:
                export_url += f"&gid={gid}"
            return {
                "kind": "google_sheet",
                "id": sheet_id,
                "export_url": export_url,
                "default_title": f"Google Sheet ({sheet_id[:8]})",
            }

        slides_match = re.search(r"/presentation/d/([a-zA-Z0-9_-]+)", path)
        if slides_match:
            slides_id = slides_match.group(1)
            return {
                "kind": "google_slides",
                "id": slides_id,
                "export_url": f"https://docs.google.com/presentation/d/{slides_id}/export/txt",
                "default_title": f"Google Slides ({slides_id[:8]})",
            }

    if host == "drive.google.com":
        file_match = re.search(r"/file/d/([a-zA-Z0-9_-]+)", path)
        file_id = file_match.group(1) if file_match else (parse_qs(parsed.query).get("id") or [None])[0]
        if file_id:
            return {
                "kind": "google_drive",
                "id": file_id,
                "export_url": f"https://drive.google.com/uc?export=download&id={file_id}",
                "default_title": f"Google Drive File ({file_id[:8]})",
            }

    return None


def _is_google_auth_wall(resp: httpx.Response) -> bool:
    final_url = str(resp.url).lower()
    if "accounts.google.com" in final_url or "ServiceLogin" in str(resp.url):
        return True
    content_type = resp.headers.get("content-type", "").lower()
    if "text/html" in content_type:
        snippet = resp.text[:2000].lower()
        if "accounts.google.com" in snippet or "sign in" in snippet and "google" in snippet:
            return True
    return False


async def scrape_url(url: str) -> tuple[str, str, dict[str, Any]]:
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        )
    }
    google_info = _parse_google_workspace_url(url)

    async with httpx.AsyncClient(follow_redirects=True, timeout=25.0) as client:
        if google_info:
            resp = await client.get(google_info["export_url"], headers=headers)
            if resp.status_code in (401, 403) or _is_google_auth_wall(resp):
                raise ValueError(
                    "Google document is private or requires sign-in. "
                    "Please set sharing to 'Anyone with the link can view' or download and upload the file directly."
                )
            resp.raise_for_status()
            content_type = resp.headers.get("content-type", "").lower()
            content_disp = resp.headers.get("content-disposition", "")
            fname_match = re.search(r'filename\*?=(?:UTF-8\'\')?"?([^";\n]+)"?', content_disp, re.IGNORECASE)
            resolved_title = fname_match.group(1).strip() if fname_match else google_info["default_title"]
            # Strip export extension if Google added one like .txt/.csv for cleaner title
            clean_title = re.sub(r"\.(txt|csv)$", "", resolved_title, flags=re.IGNORECASE).strip() or google_info["default_title"]

            kind = google_info["kind"]
            if kind == "google_sheet":
                text, meta = extract_text_from_csv(resp.content)
                meta.update({"url": url, "page_title": clean_title, "google_kind": kind, "google_id": google_info["id"]})
                return text, "csv", meta

            if kind in ("google_doc", "google_slides"):
                text = resp.text.lstrip("\ufeff").strip()
                if not text:
                    raise ValueError("Google document appears to be empty.")
                return text, "web", {
                    "url": url,
                    "page_title": clean_title,
                    "google_kind": kind,
                    "google_id": google_info["id"],
                }

            # google_drive: detect file type from headers or filename
            if "application/pdf" in content_type or resolved_title.lower().endswith(".pdf"):
                text, meta = extract_text_from_pdf(resp.content)
                meta.update({"url": url, "page_title": clean_title, "google_kind": kind})
                return text, "pdf", meta
            if "wordprocessingml" in content_type or resolved_title.lower().endswith(".docx"):
                text, meta = extract_text_from_docx(resp.content)
                meta.update({"url": url, "page_title": clean_title, "google_kind": kind})
                return text, "docx", meta
            if "spreadsheetml" in content_type or resolved_title.lower().endswith((".xlsx", ".xlsm")):
                text, meta = extract_text_from_excel(resp.content)
                meta.update({"url": url, "page_title": clean_title, "google_kind": kind})
                return text, "excel", meta
            if "text/csv" in content_type or resolved_title.lower().endswith(".csv"):
                text, meta = extract_text_from_csv(resp.content)
                meta.update({"url": url, "page_title": clean_title, "google_kind": kind})
                return text, "csv", meta

            text = resp.text.lstrip("\ufeff").strip()
            return text, "web", {"url": url, "page_title": clean_title, "google_kind": kind}

        resp = await client.get(url, headers=headers)
        resp.raise_for_status()
        content_type = resp.headers.get("content-type", "").lower()

        if "application/pdf" in content_type or url.lower().endswith(".pdf"):
            text, meta = extract_text_from_pdf(resp.content)
            meta["url"] = url
            return text, "pdf", meta

        if "wordprocessingml" in content_type or url.lower().endswith(".docx"):
            text, meta = extract_text_from_docx(resp.content)
            meta["url"] = url
            return text, "docx", meta

        if "text/plain" in content_type or "application/json" in content_type:
            return resp.text.strip(), "web", {"url": url, "content_type": content_type}

        text, meta = extract_text_from_html(resp.text, url=url)
        return text, "web", meta


def chunk_text(text: str, chunk_size: int = 1000, overlap: int = 180) -> list[str]:
    clean = re.sub(r"\r\n", "\n", text or "").strip()
    if not clean:
        return []
    if len(clean) <= chunk_size:
        return [clean]

    chunks = []
    start = 0
    n = len(clean)
    while start < n:
        end = min(start + chunk_size, n)
        if end < n:
            # Prefer breaking on newline or sentence/space boundary
            split_at = clean.rfind("\n", start + chunk_size // 2, end)
            if split_at == -1:
                split_at = clean.rfind(". ", start + chunk_size // 2, end)
            if split_at == -1:
                split_at = clean.rfind(" ", start + chunk_size // 2, end)
            if split_at > start:
                end = split_at + 1

        chunk = clean[start:end].strip()
        if chunk:
            chunks.append(chunk)
        if end >= n:
            break
        start = max(end - overlap, start + 1)

    return chunks


def _fallback_hash_embedding(text: str, dim: int = EMBEDDING_DIM) -> list[float]:
    """Deterministic normalized n-gram hash embedding when external embedding API is unavailable."""
    vec = [0.0] * dim
    tokens = re.findall(r"[a-z0-9_]+", (text or "").lower())
    if not tokens:
        vec[0] = 1.0
        return vec

    features = list(tokens)
    for i in range(len(tokens) - 1):
        features.append(f"{tokens[i]}_{tokens[i + 1]}")

    for feat in features:
        digest = hashlib.blake2b(feat.encode("utf-8"), digest_size=8).digest()
        h = int.from_bytes(digest, "little")
        idx = h % dim
        sign = 1.0 if ((h >> 12) & 1) == 0 else -1.0
        vec[idx] += sign

    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 6) for v in vec]


async def generate_embeddings(texts: list[str]) -> tuple[list[list[float]], str]:
    if not texts:
        return [], "none"

    openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
    openrouter_key = os.environ.get("OPENROUTER_API_KEY", "").strip()

    endpoints = []
    if openai_key:
        endpoints.append((
            "openai",
            "https://api.openai.com/v1/embeddings",
            openai_key,
            "text-embedding-3-small",
        ))
    if openrouter_key:
        endpoints.append((
            "openrouter",
            "https://openrouter.ai/api/v1/embeddings",
            openrouter_key,
            "openai/text-embedding-3-small",
        ))

    async with httpx.AsyncClient(timeout=30.0) as client:
        for provider_name, url, api_key, model in endpoints:
            try:
                all_vectors: list[list[float]] = []
                batch_size = 32
                for i in range(0, len(texts), batch_size):
                    batch = [t[:8000] for t in texts[i : i + batch_size]]
                    resp = await client.post(
                        url,
                        headers={
                            "Authorization": f"Bearer {api_key}",
                            "Content-Type": "application/json",
                        },
                        json={"model": model, "input": batch},
                    )
                    if resp.status_code != 200:
                        raise RuntimeError(f"{provider_name} HTTP {resp.status_code}: {resp.text[:200]}")
                    payload = resp.json()
                    data = sorted(payload.get("data", []), key=lambda x: x.get("index", 0))
                    if len(data) != len(batch):
                        raise RuntimeError("Embedding count mismatch")
                    for item in data:
                        emb = item.get("embedding", [])
                        if len(emb) != EMBEDDING_DIM:
                            raise RuntimeError(f"Unexpected embedding dim {len(emb)}")
                        all_vectors.append(emb)
                return all_vectors, provider_name
            except Exception as exc:
                print(f"[kb] embedding provider {provider_name} failed, trying fallback: {exc}")

    return [_fallback_hash_embedding(t) for t in texts], "local-hash"


async def summarize_document(title: str, source_type: str, text: str) -> str:
    snippet = (text or "").strip()[:3500]
    if not snippet:
        return "Empty document."

    openrouter_key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
    model_name = os.environ.get("OPENROUTER_MODEL", "inclusionai/ling-3.0-flash-fin:free")

    url = None
    key = None
    model = None
    if openrouter_key:
        url = "https://openrouter.ai/api/v1/chat/completions"
        key = openrouter_key
        model = model_name
    elif openai_key:
        url = "https://api.openai.com/v1/chat/completions"
        key = openai_key
        model = "gpt-4o-mini"

    if url and key:
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(
                    url,
                    headers={
                        "Authorization": f"Bearer {key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": model,
                        "messages": [
                            {
                                "role": "system",
                                "content": "Summarize the uploaded document in 2-3 concise sentences focusing on key topics, entities, and facts.",
                            },
                            {
                                "role": "user",
                                "content": f"Title: {title}\nType: {source_type}\n\nContent:\n{snippet}",
                            },
                        ],
                        "max_tokens": 180,
                    },
                )
                if resp.status_code == 200:
                    data = resp.json()
                    content = data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
                    if content:
                        return content
        except Exception as exc:
            print(f"[kb] summary generation failed, using extractive fallback: {exc}")

    first_lines = " ".join(snippet.splitlines()[:4]).strip()
    return first_lines[:260] + ("..." if len(first_lines) > 260 else "")


async def ingest_knowledge_content(
    *,
    title: str,
    content: str,
    source_type: str,
    source_name: str,
    metadata: dict[str, Any] | None = None,
    owner_id: str | None = None,
    access_token: str | None = None,
    save_to_db: bool = True,
) -> dict[str, Any]:
    clean_content = (content or "").strip()
    if not clean_content:
        raise ValueError("No readable text content found in the provided source.")

    chunks = chunk_text(clean_content)
    summary = await summarize_document(title, source_type, clean_content)
    meta = dict(metadata or {})

    doc_record = None
    embedding_provider = "none"

    if save_to_db:
        embeddings, embedding_provider = await generate_embeddings(chunks)
        meta["embedding_provider"] = embedding_provider

        client = create_supabase_client(access_token)
        doc_payload: dict[str, Any] = {
            "title": title,
            "source_type": source_type,
            "source_name": source_name,
            "summary": summary,
            "metadata": meta,
            "chunk_count": len(chunks),
        }
        if _is_uuid(owner_id):
            doc_payload["owner_id"] = owner_id

        doc_res = client.table("knowledge_documents").insert(doc_payload).execute()
        if not doc_res.data:
            raise RuntimeError("Failed to insert knowledge document into Supabase.")
        doc_record = doc_res.data[0]
        doc_id = doc_record["id"]

        chunk_rows = []
        for idx, (chunk_str, emb) in enumerate(zip(chunks, embeddings)):
            row: dict[str, Any] = {
                "document_id": doc_id,
                "chunk_index": idx,
                "content": chunk_str,
                "metadata": {"title": title, "source_type": source_type},
                "embedding": emb,
            }
            if _is_uuid(owner_id):
                row["owner_id"] = owner_id
            chunk_rows.append(row)

        for i in range(0, len(chunk_rows), 50):
            client.table("knowledge_chunks").insert(chunk_rows[i : i + 50]).execute()

    return {
        "document": doc_record or {
            "id": None,
            "title": title,
            "source_type": source_type,
            "source_name": source_name,
            "summary": summary,
            "chunk_count": len(chunks),
            "metadata": meta,
        },
        "summary": summary,
        "chunk_count": len(chunks),
        "embedding_provider": embedding_provider,
        "saved_to_db": save_to_db,
        "extracted_text": clean_content[:12000],
    }


async def search_knowledge_base(
    query: str,
    *,
    top_k: int = 6,
    owner_id: str | None = None,
    access_token: str | None = None,
) -> list[dict[str, Any]]:
    clean_query = (query or "").strip()
    if not clean_query:
        return []

    client = create_supabase_client(access_token)
    filter_owner = owner_id if _is_uuid(owner_id) else None

    try:
        vectors, _ = await generate_embeddings([clean_query])
        query_vec = vectors[0]
        res = client.rpc(
            "match_knowledge_chunks",
            {
                "query_embedding": query_vec,
                "match_count": top_k,
                "filter_owner_id": filter_owner,
                "similarity_threshold": 0.12,
            },
        ).execute()
        if res.data:
            return res.data
    except Exception as exc:
        print(f"[kb] vector RPC search failed, falling back to text match: {exc}")

    # Keyword fallback if RPC has no matches or vector extension isn't queried
    try:
        terms = [t for t in re.findall(r"[A-Za-z0-9_]{3,}", clean_query)][:4]
        if not terms:
            return []
        q = client.table("knowledge_chunks").select("id, document_id, chunk_index, content, metadata")
        if filter_owner:
            q = q.or_(f"owner_id.is.null,owner_id.eq.{filter_owner}")
        q = q.ilike("content", f"%{terms[0]}%").limit(top_k)
        res = q.execute()
        rows = res.data or []
        return [
            {
                "id": r.get("id"),
                "document_id": r.get("document_id"),
                "document_title": (r.get("metadata") or {}).get("title", "Knowledge Doc"),
                "source_type": (r.get("metadata") or {}).get("source_type", "text"),
                "chunk_index": r.get("chunk_index", 0),
                "content": r.get("content", ""),
                "similarity": 0.5,
            }
            for r in rows
        ]
    except Exception as exc:
        print(f"[kb] keyword fallback failed: {exc}")
        return []


def list_knowledge_documents(
    *,
    owner_id: str | None = None,
    access_token: str | None = None,
) -> list[dict[str, Any]]:
    client = create_supabase_client(access_token)
    q = (
        client.table("knowledge_documents")
        .select("id, title, source_type, source_name, summary, metadata, chunk_count, created_at")
        .order("created_at", desc=True)
        .limit(100)
    )
    if _is_uuid(owner_id):
        q = q.or_(f"owner_id.is.null,owner_id.eq.{owner_id}")
    res = q.execute()
    return res.data or []


def delete_knowledge_document(
    document_id: str,
    *,
    access_token: str | None = None,
) -> bool:
    client = create_supabase_client(access_token)
    client.table("knowledge_documents").delete().eq("id", document_id).execute()
    return True
