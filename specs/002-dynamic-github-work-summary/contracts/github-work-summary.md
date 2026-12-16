# Contracts: Dynamic GitHub Work Summary

**Feature**: `002-dynamic-github-work-summary`
**Date**: 2026-12-15

## 1. GitHub REST API Client (`chrome-extension/github.js` or module in `chrome-extension/`)

### `fetchRepoCommits({ token, repo, branch, sinceIso, untilIso, author })`
- **Endpoint**: `GET https://api.github.com/repos/{owner}/{repo}/commits`
- **Headers**:
  - `Accept: application/vnd.github+json`
  - `Authorization: Bearer {token}` (when token is provided)
  - `X-GitHub-Api-Version: 2022-11-28`
- **Query Params**:
  - `since`: ISO 8601 UTC string (`dateFrom.toISOString()`)
  - `until`: ISO 8601 UTC string (`dateTo.toISOString()`)
  - `sha`: `branch` (omitted when empty so GitHub uses repository default branch)
  - `per_page`: `100`
  - `page`: `1..N` (paginated up to a safe cap, e.g., 5 pages / 500 commits)
- **Author Filtering**:
  - Client-side match against `commit.author?.login`, `commit.commit?.author?.name`, and `commit.commit?.author?.email` (case-insensitive) using the contributor's `github_username`, `email`, and `name` so commits aren't missed if Git author email differs from GitHub login.
- **Error Contract**:
  - `401 Unauthorized`: `{ error: "INVALID_TOKEN", message: "GitHub token is invalid or expired." }`
  - `403 / 404`: `{ error: "REPO_INACCESSIBLE", repo, message: "Cannot access {repo}. Check repository name or token permissions." }`
  - `409 Conflict`: Empty repository (0 commits) → treat as `[]` (no commits), not an error.

### `validateGitHubConnection(token, repo?)`
- Calls `GET https://api.github.com/user` (validates token) and optionally `GET https://api.github.com/repos/{owner}/{repo}` (validates repo access and returns `default_branch`).

## 2. Dynamic Query Intent & Date Parser Contract

### `parseWorkQueryIntent(userQuery, appState)`
Extracts:
- `contributor`: Matched `employee` from `appState.employees` (by `name` or `github_username`, case-insensitive word/fuzzy match) or `null`.
- `dateRange`: `{ dateFrom: Date, dateTo: Date, periodLabel: string }`
  - Supports: `"today"` (default when contributor work is asked without a date), `"yesterday"`, `"last N days"` / `"past N days"`, `"this week"`, `"last week"`, `"from YYYY-MM-DD to YYYY-MM-DD"`, `"on YYYY-MM-DD"`.
- `sourceFilter`:
  - `"github"` if query explicitly requests git/github-only (e.g., `"only git"`, `"only github"`, `"github commits only"`, `"from github"` without `"and manual"`).
  - `"manual"` if query explicitly requests manual-only (e.g., `"only manual"`, `"manual updates only"`, `"without github"`).
  - `"both"` otherwise (default).
- `targetProjects`:
  - Explicit project mentioned in query, else contributor's assigned projects from `project_members` (with fallback to all projects having `github_repo` if no `project_members` rows exist for that contributor).

## 3. Deduplication & Summary Contract

### `deduplicateWorkItems(commits, manualUpdates)`
1. Drop merge commits matching `/^merge\s+(branch|pull request|remote-tracking)/i`.
2. Normalize each task/commit subject (lowercase, strip conventional prefixes `feat:|fix:|chore:|wip:` and punctuation).
3. Group exact/near-identical normalized titles within the same project, keeping the clearest label and tracking count.
4. Return structured items ready for either:
   - **LLM prompt context** (`queryLLMAgent`), instructing the model to summarize and further merge semantically identical tasks across GitHub commits and manual updates.
   - **Local Smart Engine** (`answerWithSmartEngine`), producing a clean Markdown summary grouped by project and date.
