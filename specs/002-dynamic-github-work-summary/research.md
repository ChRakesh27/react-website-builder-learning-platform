# Research: Dynamic GitHub Work Summary

**Feature**: `002-dynamic-github-work-summary`
**Date**: 2026-12-15

## 1. GitHub Private Repository Commit Retrieval in Chrome Extension (MV3)

- **Decision**: Use the official GitHub REST API (`https://api.github.com`) directly from the Chrome extension using `fetch` with a user-supplied Personal Access Token (PAT, classic `repo` scope or fine-grained PAT with `Contents: Read-only` on selected repositories), and add `"https://api.github.com/*"` to `host_permissions` in `chrome-extension/manifest.json`.
- **Rationale**:
  - Manifest V3 extensions can make authenticated CORS-free requests to hosts declared in `host_permissions` without needing a proxy backend.
  - `GET /repos/{owner}/{repo}/commits` natively supports `sha` (branch/ref), `since` (ISO 8601 UTC timestamp), `until` (ISO 8601 UTC timestamp), `author` (GitHub login or email), and `per_page=100` pagination.
  - Storing the PAT exclusively in `chrome.storage.local` (`githubToken`) ensures private repo credentials never leave the user's browser or get synced to Supabase.
- **Alternatives Considered**:
  - *GitHub OAuth App flow (`chrome.identity`)*: Requires hosting a client secret / token-exchange backend; overkill for contributors who already have GitHub PATs.
  - *Server-side Supabase Edge Function*: Would require storing or passing user PATs through a backend, conflicting with the clarified requirement to keep GitHub tokens local per browser/user.

## 2. Dynamic Relative & Explicit Date Range Resolution

- **Decision**: Extend `resolveDateRange(query)` in `chrome-extension/popup.js` to parse dynamic relative day expressions (`last N days`, `past N days`, `N days`, `today`, `yesterday`, `this week`, `last week`) and explicit date ranges (`from YYYY-MM-DD to YYYY-MM-DD`, `on YYYY-MM-DD`) in the user's local timezone, converting local `00:00:00`–`23:59:59` bounds to ISO 8601 UTC strings (`toISOString()`) for GitHub's `since` and `until` query parameters.
- **Rationale**:
  - "Today" and "last 3 days" must align with the user's local calendar days (e.g., `last 3 days` = start of `(today - 2 days)` at `00:00:00` local time through end of `today` at `23:59:59` local time, or configurable inclusive N-day window).
  - Defaulting to "today" when a contributor work query omits a timeframe matches the spec assumption.
- **Alternatives Considered**:
  - *UTC-only day boundaries*: Causes late-evening or early-morning local commits to fall on the wrong day for non-UTC users.

## 3. Contributor-to-Project-to-Repository Resolution

- **Decision**: Store `github_repo` (e.g., `owner/repo` or full GitHub URL normalized to `owner/repo`) and optional `github_branch` on `projects` in Supabase (shared workspace), and store `github_username` (and/or `github_email`) on `employees` in Supabase (shared workspace), with `project_members` linking employees to their active projects.
- **Rationale**:
  - Reuses the existing `projects`, `employees`, and `project_members` Supabase tables already synced by `syncSupabaseData()` in `popup.js`.
  - When the user asks "What did Rakesh work on today?", the extension resolves `Rakesh` → employee record (`github_username`, `email`, `name`) → active projects via `project_members` (or all projects with `github_repo` if `project_members` has no rows for that employee) → fetches commits from each project's `github_repo` on its configured `github_branch` (or repository default branch).
  - Note: If Supabase schema columns (`github_repo`, `github_branch`, `github_username`) are not yet present in the remote database, `supabaseRequest` should gracefully handle missing columns or store fallback mappings in `chrome.storage.local` until the migration is applied.
- **Alternatives Considered**:
  - *Local-only JSON mapping*: Would not satisfy the requirement to share project-to-repository and contributor mappings across the team workspace.

## 4. Deduplication & Unified Summarization (GitHub + Manual Updates)

- **Decision**: Implement a two-stage pipeline:
  1. **Deterministic Pre-Processing**: Exclude automated merge commits (`^Merge (branch|pull request)`), normalize commit subjects (strip conventional-commit prefixes/WIP tags like `wip:`, `fixup!`, trailing punctuation for similarity comparison), collapse exact/near-identical commit subjects within the same project, and filter manual updates + GitHub commits by requested source (`both` by default, `github` if user specifies git/github only, `manual` if user specifies manual only).
  2. **AI / Smart-Engine Summarization**: Pass the pre-deduplicated GitHub commits alongside manual `teamUpdates` into `queryLLMAgent` (with explicit instructions to merge overlapping GitHub + manual tasks into one unified deduplicated summary per project/date), and enhance `answerWithSmartEngine` / `buildSmartStructuredReport` with the same deterministic deduplication when running in local/offline mode.
- **Rationale**:
  - Deterministic pre-filtering reduces token usage and guarantees merge noise and exact duplicates are removed even without an LLM key.
  - LLM summarization handles semantic duplicates (e.g., commit `"fix auth token refresh"` + manual update `"Fixed login token expiry issue"`).
- **Alternatives Considered**:
  - *LLM-only deduplication*: Fails when running in local smart-engine mode (`aiProvider === "local"` or no API key) and wastes tokens on repetitive WIP/merge commits.
