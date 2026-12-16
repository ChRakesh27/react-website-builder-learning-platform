# Implementation Plan: Dynamic GitHub Work Summary

**Branch**: `002-dynamic-github-work-summary` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

## Summary

Add dynamic private GitHub repository commit retrieval, contributor/project mapping, and deduplicated work summarization to the **TeamPulse AI** Chrome extension (`chrome-extension/`). Users store their GitHub Personal Access Token locally in `chrome.storage.local`, map projects to private repositories (`owner/repo`, optional branch) and contributors to GitHub usernames in the shared Supabase workspace, and ask natural-language questions (e.g., `"What did Rakesh work on today?"`, `"last 3 days"`) in the AI Reports chat. By default, GitHub commits on the default (or configured) branch are combined with manual updates into one unified, deduplicated summary, with explicit filtering when the user requests only GitHub or only manual updates.

## Technical Context

**Language/Version**: Vanilla JavaScript (ES2022), HTML5, CSS3 (Chrome Extension Manifest V3)  
**Primary Dependencies**: Chrome Extension APIs (`storage`, `sidePanel`, `alarms`, `notifications`), GitHub REST API v3 (`https://api.github.com`), Supabase REST API, OpenRouter / OpenAI / Gemini LLM APIs  
**Storage**: `chrome.storage.local` (private `githubToken`, cached workspace data, chat history) + Supabase PostgreSQL (`projects`, `employees`, `project_members`)  
**Testing**: Manual end-to-end validation in Chrome (`quickstart.md`) + Node.js unit test script for date-range parsing, query intent, and deduplication logic  
**Target Platform**: Google Chrome (Manifest V3 Side Panel & Popup)  
**Project Type**: Chrome Extension (`chrome-extension/`)  
**Performance Goals**: <10 seconds end-to-end summary for up to 5 linked private repositories (`SC-001`)  
**Constraints**: Private GitHub token MUST remain local to the browser (`chrome.storage.local`); no external backend proxy; default branch only unless per-project branch configured  
**Scale/Scope**: Team workspace (~5–50 projects, ~5–50 contributors, up to 500 commits per repo per query window)

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- `.specify/memory/constitution.md` currently contains the default placeholder template with no project-specific rules ratified.
- **Post-Design Check**: Design adheres to Manifest V3 least-privilege principles (only `https://api.github.com/*` added to `host_permissions`), keeps sensitive GitHub PATs strictly local to `chrome.storage.local`, and reuses existing Supabase + AI/Smart Engine architecture in `chrome-extension/popup.js` without introducing unnecessary frameworks or external servers. **PASS**.

## Project Structure

### Documentation (this feature)

```text
specs/002-dynamic-github-work-summary/
├── plan.md              # This file ($speckit-plan command output)
├── research.md          # Phase 0 output ($speckit-plan command)
├── data-model.md        # Phase 1 output ($speckit-plan command)
├── quickstart.md        # Phase 1 output ($speckit-plan command)
├── contracts/
│   └── github-work-summary.md
└── tasks.md             # Phase 2 output ($speckit-tasks command - NOT created by $speckit-plan)
```

### Source Code (repository root)

```text
chrome-extension/
├── manifest.json        # Add https://api.github.com/* to host_permissions
├── github.js            # New module: GitHub API client, dynamic date/intent parser, commit deduplication
├── popup.html           # Settings UI (GitHub PAT) & Manage UI (repo/branch/GitHub username fields) + script tag
├── sidepanel.html       # Settings UI (GitHub PAT) & Manage UI (repo/branch/GitHub username fields) + script tag
└── popup.js             # Integrate GitHub fetch + unified deduplicated summary into processUserQuery, Manage, Settings, Supabase sync
```

**Structure Decision**: Keep the existing vanilla JS Chrome extension structure under `chrome-extension/`, extracting GitHub API communication, dynamic date/intent parsing, and deterministic commit deduplication into a dedicated `chrome-extension/github.js` module loaded by `popup.html` and `sidepanel.html` before `popup.js`. This keeps `popup.js` maintainable and makes the core parsing/deduplication logic directly unit-testable in Node.js.

## Complexity Tracking

No constitution violations or extra architectural complexity introduced.
