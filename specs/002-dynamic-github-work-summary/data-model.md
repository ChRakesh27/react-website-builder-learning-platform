# Data Model: Dynamic GitHub Work Summary

**Feature**: `002-dynamic-github-work-summary`
**Date**: 2026-12-15

## Entities

### 1. Local Extension Settings (`chrome.storage.local`)
Stored locally per browser/user; never synced to Supabase.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `githubToken` | string | No (required for private repos) | Personal Access Token (PAT) for GitHub API authentication |
| `githubUsernameSelf` | string | No | Optional cached login of the authenticated token owner (`GET /user`) |

### 2. Project Repository Mapping (`projects` table in Supabase + `appState.projects`)
Shared across the team workspace. Extends existing `projects` entity.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | uuid / string | Yes | Existing project primary key |
| `name` | string | Yes | Project display name |
| `github_repo` | string | No | Normalized `owner/repo` slug (parsed from URL or `owner/repo` input) |
| `github_branch` | string | No | Optional branch override; `null`/empty means repository default branch |

**Validation Rules**:
- `github_repo` must match `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$` after normalizing `https://github.com/owner/repo(.git)?`.

### 3. Contributor Identity (`employees` table in Supabase + `appState.employees`)
Shared across the team workspace. Extends existing `employees` entity.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | uuid / string | Yes | Existing employee primary key |
| `name` | string | Yes | Team member display name (e.g., `"Rakesh"`) |
| `email` | string | No | Existing email (also used as fallback commit author email match) |
| `github_username` | string | No | GitHub login/username (e.g., `"rakesh-dev"`) for commit author matching |

**Relationships**:
- `project_members` (`project_id`, `employee_id`) determines which projects a contributor is actively working on.
- If an employee has no explicit `project_members` entries, queries fall back to all workspace projects that have `github_repo` configured (filtered by commit author).

### 4. Commit Record (Transient / In-Memory per Query)
Fetched dynamically from GitHub for the resolved date range.

| Field | Type | Description |
|-------|------|-------------|
| `sha` | string | Commit SHA |
| `shortSha` | string | First 7 characters of `sha` |
| `message` | string | Full commit message |
| `title` | string | First line (subject) of commit message |
| `authorName` | string | Git commit author name |
| `authorEmail` | string | Git commit author email |
| `authorLogin` | string | GitHub user login (if linked to a GitHub account) |
| `date` | string (ISO 8601) | Commit author timestamp |
| `localDate` | string (`YYYY-MM-DD`) | Date formatted in user's local timezone |
| `projectId` | string | Matched workspace project ID |
| `projectName` | string | Matched workspace project name |
| `repo` | string | `owner/repo` |
| `branch` | string | Branch queried |
| `url` | string | GitHub HTML commit URL |

### 5. Unified Work Summary (Transient Response Model)
Returned to the AI Reports chat UI.

| Field | Type | Description |
|-------|------|-------------|
| `contributor` | string \| null | Target contributor name (or `null` for whole team) |
| `dateRange` | `{ dateFrom: Date, dateTo: Date, periodLabel: string }` | Resolved local-timezone window |
| `sourceFilter` | `"both" \| "github" \| "manual"` | `"both"` by default; `"github"` or `"manual"` when explicitly requested |
| `projects` | `Array<{ projectName, tasks: string[], commitCount, manualCount }>` | Deduplicated task summaries grouped by project |
| `warnings` | `string[]` | Per-repo permission/network errors or missing mapping notices |
