---

description: "Task list for Dynamic GitHub Work Summary feature in Chrome extension"
---

# Tasks: Dynamic GitHub Work Summary

**Input**: Design documents from `/specs/002-dynamic-github-work-summary/`
**Prerequisites**: `plan.md` (required), `spec.md` (required for user stories), `research.md`, `data-model.md`, `contracts/github-work-summary.md`, `quickstart.md`

**Tests**: Unit tests for date-range parsing, query intent extraction, and deduplication are included as part of the Chrome extension Node-testable module per `plan.md`.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (e.g., `US1`, `US2`, `US3`)
- Include exact file paths in descriptions

## Path Conventions

- **Chrome Extension**: `chrome-extension/` at repository root
- **Tests**: `chrome-extension/tests/` for Node-runnable unit tests of `chrome-extension/github.js`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Manifest permissions, module scaffolding, and HTML script wiring

- [X] T001 Add `"https://api.github.com/*"` to `host_permissions` in `chrome-extension/manifest.json`
- [X] T002 Create `chrome-extension/github.js` module skeleton exporting helpers for browser (`window.TeamPulseGitHub`) and Node.js (`module.exports`)
- [X] T003 [P] Include `<script src="github.js"></script>` before `popup.js` in `chrome-extension/popup.html`
- [X] T004 [P] Include `<script src="github.js"></script>` before `popup.js` in `chrome-extension/sidepanel.html`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core GitHub REST client, local token state, and Supabase workspace schema sync needed by all user stories

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [X] T005 Implement repo slug normalizer (`normalizeGitHubRepo` enforcing `data-model.md` `Project Repository Mapping.github_repo` format) in `chrome-extension/github.js`
- [X] T006 Implement `fetchRepoCommits` and `validateGitHubConnection` against GitHub REST API v3 (default branch or `Project Repository Mapping.github_branch` per `data-model.md`, `since`/`until` ISO timestamps, pagination up to 5 pages) in `chrome-extension/github.js`
- [X] T007 Extend `appState` and `loadState()` in `chrome-extension/popup.js` to load `githubToken` (`data-model.md` `Local Extension Settings.githubToken`) and `githubUsernameSelf` from `chrome.storage.local`
- [X] T008 Extend `syncSupabaseData()` in `chrome-extension/popup.js` to preserve `github_repo`, `github_branch`, and `github_username` fields on synced `projects` and `employees` records

**Checkpoint**: Foundation ready — user story implementation can now begin

---

## Phase 3: User Story 1 - Ask About a Contributor's Work for a Dynamic Date Range (Priority: P1) 🎯 MVP

**Goal**: Enable natural-language queries like `"What did Rakesh work on today?"` or `"last 3 days"` in AI Reports to fetch commits from mapped private repos, combine with manual updates by default (or filter to GitHub-only / manual-only when specified), deduplicate tasks, and display a clean project-grouped summary.

**Independent Test**: Seed `githubToken` in `chrome.storage.local` and a mapped project/contributor in `appState`, ask `"What did Rakesh work on today?"`, `"What did Rakesh work on in the last 3 days?"`, `"only from GitHub"`, and `"only manual updates"`, and verify accurate date-windowed, deduplicated responses.

### Implementation for User Story 1

- [X] T009 [P] [US1] Implement `resolveDynamicDateRange(query, now)` supporting `"today"`, `"yesterday"`, `"last N days"` / `"past N days"`, `"this week"`, `"last week"`, `"from YYYY-MM-DD to YYYY-MM-DD"`, and `"on YYYY-MM-DD"` in local timezone in `chrome-extension/github.js`
- [X] T010 [P] [US1] Implement `parseWorkQueryIntent(userQuery, appState)` to extract target `contributor`, `dateRange` (defaulting to today), `sourceFilter` (`"both"` | `"github"` | `"manual"`), and `targetProjects` (via `project_members` with fallback to all projects having `github_repo`) in `chrome-extension/github.js`
- [X] T011 [P] [US1] Implement `filterCommitsByContributor(commits, employee)` matching `author.login`, `commit.author.name`, and `commit.author.email` against `Contributor Identity.github_username`, `email`, and `name` (`data-model.md`) in `chrome-extension/github.js`
- [X] T012 [US1] Implement `deduplicateWorkItems(commits, manualUpdates)` to drop merge commits, normalize conventional/WIP prefixes, and collapse repeated/overlapping tasks per project in `chrome-extension/github.js`
- [X] T013 [US1] Create `fetchGitHubWorkForQuery(intent, appState)` orchestrating multi-repo commit retrieval across the contributor's projects in `chrome-extension/popup.js`
- [X] T014 [US1] Integrate GitHub commit context, source filtering (`"both"` / `"github"` / `"manual"`), and unified deduplication instructions into `processUserQuery` and `queryLLMAgent` in `chrome-extension/popup.js`
- [X] T015 [US1] Update `answerWithSmartEngine` and `buildSmartStructuredReport` in `chrome-extension/popup.js` to render unified deduplicated GitHub + manual summaries when running in local/fallback mode
- [X] T016 [P] [US1] Add Node.js unit tests for `resolveDynamicDateRange`, `parseWorkQueryIntent`, `normalizeGitHubRepo`, and `deduplicateWorkItems` in `chrome-extension/tests/github.test.js`

**Checkpoint**: User Story 1 (MVP) is functional and independently testable

---

## Phase 4: User Story 2 - Configure Private GitHub Access and Project-to-Repository Mapping (Priority: P2)

**Goal**: Provide Settings UI for saving/testing the local GitHub PAT and Manage UI fields for linking projects to private GitHub repositories (with optional branch) and linking employees to their GitHub username.

**Independent Test**: Open Settings tab, save & test a GitHub PAT; open Manage tab, set `github_repo` + `github_branch` on a project and `github_username` on an employee, reload extension, and verify values persist.

### Implementation for User Story 2

- [X] T017 [P] [US2] Add GitHub Personal Access Token input, **Test & Save GitHub Token** button, and connection status badge to Settings tab in `chrome-extension/popup.html`
- [X] T018 [P] [US2] Add GitHub Personal Access Token input, **Test & Save GitHub Token** button, and connection status badge to Settings tab in `chrome-extension/sidepanel.html`
- [X] T019 [US2] Wire Settings GitHub token load, save (`chrome.storage.local`), and `validateGitHubConnection` handler in `initSettings()` in `chrome-extension/popup.js`
- [X] T020 [US2] Add `github_repo` and `github_branch` inputs to Project Manage form and `github_username` input to Employee Manage form in `renderManageForm()`, `handleManageFormSubmit()`, and `renderManageList()` in `chrome-extension/popup.js` (with graceful local fallback if Supabase columns are not yet migrated)

**Checkpoint**: User Stories 1 and 2 work together end-to-end without manual storage seeding

---

## Phase 5: User Story 3 - Handle Empty Activity, Partial Access, and Ambiguous Queries (Priority: P3)

**Goal**: Ensure honest, actionable messaging when no commits exist in the date range, when a private repo returns 401/403/404, or when contributor/project mappings are missing.

**Independent Test**: Query a date with 0 commits, query with an invalid repo slug on one of two projects, and query an unmapped contributor, verifying clear warnings without fabricated tasks.

### Implementation for User Story 3

- [X] T021 [US3] Enhance `fetchGitHubWorkForQuery` in `chrome-extension/popup.js` to collect per-repository errors (`INVALID_TOKEN`, `REPO_INACCESSIBLE`) and missing-mapping warnings without aborting other accessible repositories
- [X] T022 [US3] Surface empty-activity notices and per-repository warning banners cleanly in both `queryLLMAgent` and `answerWithSmartEngine` responses in `chrome-extension/popup.js`

**Checkpoint**: All user stories (P1, P2, P3) are independently functional and resilient

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Documentation, UI hints, and final end-to-end validation

- [X] T023 [P] Add example GitHub query chips/tips (e.g., `"What did Rakesh work on today?"`) in `chrome-extension/popup.html` and `chrome-extension/sidepanel.html`
- [X] T024 [P] Document GitHub PAT setup and Supabase optional columns (`github_repo`, `github_branch`, `github_username`) in `chrome-extension/README.md`
- [X] T025 Run unit tests (`node chrome-extension/tests/github.test.js`) and verify all scenarios in `specs/002-dynamic-github-work-summary/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies — start immediately.
- **Foundational (Phase 2)**: Depends on Phase 1 (`T001`–`T004`) — BLOCKS all user stories.
- **User Story 1 (Phase 3 - MVP)**: Depends on Phase 2 (`T005`–`T008`).
- **User Story 2 (Phase 4)**: Depends on Phase 2 (`T005`–`T008`); can run in parallel with Phase 3.
- **User Story 3 (Phase 5)**: Depends on `T013`–`T015` from Phase 3.
- **Polish (Phase 6)**: Depends on Phases 3, 4, and 5.

### Parallel Opportunities

- `T003` and `T004` (`popup.html` and `sidepanel.html`) can run in parallel.
- Within US1: `T009`, `T010`, `T011`, and `T016` (all in `github.js` / `tests/github.test.js`) can be developed in parallel before `popup.js` integration (`T013`–`T015`).
- Within US2: `T017` (`popup.html`) and `T018` (`sidepanel.html`) can run in parallel.
- Within Polish: `T023` and `T024` can run in parallel.

---

## Parallel Example: User Story 1

```text
# Parallelizable pure-logic tasks in chrome-extension/github.js & tests:
- T009 [P] [US1] resolveDynamicDateRange in chrome-extension/github.js
- T010 [P] [US1] parseWorkQueryIntent in chrome-extension/github.js
- T011 [P] [US1] filterCommitsByContributor in chrome-extension/github.js
- T016 [P] [US1] Unit tests in chrome-extension/tests/github.test.js
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 (Setup) + Phase 2 (Foundational).
2. Complete Phase 3 (User Story 1 — dynamic date parsing, GitHub commit fetch, unified deduplication, AI/Smart Engine summary).
3. **STOP and VALIDATE**: Run `node chrome-extension/tests/github.test.js` and test US1 in Chrome.

### Incremental Delivery

1. Setup + Foundational → Core GitHub API & state ready.
2. Add User Story 1 → MVP query & deduplicated summary working.
3. Add User Story 2 → Self-service Settings & Manage UI for tokens, repos, and contributor mapping.
4. Add User Story 3 → Resilient empty-state & per-repo error reporting.
5. Polish → Example prompts, README docs, and full `quickstart.md` validation.
