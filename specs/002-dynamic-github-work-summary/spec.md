# Feature Specification: Dynamic GitHub Work Summary

**Feature Branch**: `002-dynamic-github-work-summary`

**Created**: 2026-12-15

**Status**: Draft

**Input**: User description: "need to create new feture in chrome extension. i have github for each project, private repo, i'm the contributer for that, can i get the commit msgs respective dates, like today, last 2 days, 3 day.... i need like dynamic If I ask what Rakesh worked on today, it should get the date from the GitHub repository that Rakesh is working projects, It should respond by summarising and removing duplicate tasks."

## Clarifications

### Session 2026-12-15

- Q: Which GitHub branches should be checked when retrieving a contributor's commits for a date range? → A: Default branch only (e.g., `main` or `master`), unless a specific branch is configured per project.
- Q: When you ask the AI chat what a team member worked on, how should GitHub commits interact with existing manual team updates? → A: By default, combine GitHub commits and manual updates into one unified, deduplicated summary; if the user explicitly specifies only manual updates or only Git/GitHub commits, answer using only that requested source.
- Q: How should the GitHub access credential be stored and scoped across users of the extension? → A: Store the GitHub token locally per browser/user, while sharing project-to-repository and contributor mappings in the team workspace.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Ask About a Contributor's Work for a Dynamic Date Range (Priority: P1)

A team lead or contributor opens the Chrome extension's AI reporting chat and asks a natural-language question about what a specific person worked on over a dynamic time period (for example, "What did Rakesh work on today?", "Show Rakesh's work for the last 2 days", or "What did Rakesh do in the last 3 days?"). The extension resolves the requested date range, checks the private GitHub repositories for the projects that contributor is working on, retrieves their commits for those dates, removes duplicate or repetitive tasks, and presents a clean, summarized report.

**Why this priority**: This is the core user journey requested—turning natural-language questions about a contributor's daily or multi-day activity into an accurate, deduplicated summary from private project repositories.

**Independent Test**: Can be fully tested by configuring at least one private project repository and a contributor identity, asking "What did Rakesh work on today?" and "What did Rakesh work on in the last 3 days?", and verifying that only matching commits from Rakesh's projects in those date windows are summarized without duplicate tasks.

**Acceptance Scenarios**:

1. **Given** a contributor (e.g., Rakesh) is linked to one or more private project repositories and has commits today, **When** the user asks "What did Rakesh work on today?", **Then** the extension retrieves today's commits authored by Rakesh across his active project repositories, removes duplicate tasks, and displays a concise summary grouped by project.
2. **Given** Rakesh has commits spanning multiple days, **When** the user asks for a dynamic window such as "last 2 days", "last 3 days", or "last 7 days", **Then** the extension dynamically calculates the start and end dates relative to the current date in the user's local timezone and returns a date-aware summary covering that exact window.
3. **Given** Rakesh made multiple commits for the same underlying task (e.g., "fix login bug", "fix login bug typo", "wip login fix") or logged the same task manually, **When** the summary is generated, **Then** those repetitive entries across commits and manual updates are consolidated into a single clear task entry rather than listed as duplicates.
4. **Given** the user's query explicitly asks for only Git/GitHub commits or only manual updates (e.g., "only from GitHub" or "only manual updates"), **When** the summary is generated, **Then** the extension restricts the response to that specified source.

---

### User Story 2 - Configure Private GitHub Access and Project-to-Repository Mapping (Priority: P2)

A user connects their GitHub access credentials in the Chrome extension and links each tracked project to its corresponding private GitHub repository, along with contributor identity mappings (e.g., matching team member names like "Rakesh" to their GitHub username or commit author identity).

**Why this priority**: Private repositories cannot be queried without authorization, and project/contributor mapping is required so the extension knows which repositories belong to which projects and which commits belong to which team member.

**Independent Test**: Can be tested by opening the extension settings/management view, entering a GitHub credential, linking a private repository to a project, mapping a contributor name, and confirming the extension verifies access to the repository.

**Acceptance Scenarios**:

1. **Given** the user has a private GitHub repository for a project, **When** they enter their GitHub access credential and link the repository to the project, **Then** the extension validates access and saves the configuration securely for future queries.
2. **Given** a team member's display name (e.g., "Rakesh") differs from their GitHub username or commit author name, **When** the user maps the contributor's GitHub identity in the extension, **Then** queries referencing "Rakesh" accurately match commits authored by that GitHub identity.

---

### User Story 3 - Handle Empty Activity, Partial Access, and Ambiguous Queries (Priority: P3)

When a contributor has no commits in the requested date range, when a private repository is unreachable or lacks permission, or when a query omits a date or contributor, the extension responds clearly and helpfully without failing silently or fabricating work items.

**Why this priority**: Reliable error handling and honest reporting build user trust and prevent misleading summaries when repositories have no activity or encounter permission issues.

**Independent Test**: Can be tested by querying a date range with zero commits, querying with an expired/invalid repository permission, and asking a query without a timeframe, verifying clear, accurate feedback in each case.

**Acceptance Scenarios**:

1. **Given** Rakesh has no commits in his project repositories for "today", **When** the user asks "What did Rakesh work on today?", **Then** the extension clearly states that no commits were found for Rakesh today across the checked repositories.
2. **Given** one of the linked private repositories returns an authorization or network error, **When** a summary is requested, **Then** the extension reports which repository could not be accessed while still summarizing any repositories that succeeded.

---

### Edge Cases

- **Timezone boundaries**: "Today" and "last N days" must align with the user's local calendar day so late-evening or early-morning commits are attributed to the expected date.
- **Multiple projects per contributor**: If a contributor works across 3 private repositories, commits from all 3 must be fetched and attributed to their respective project names without mixing tasks across projects.
- **Merge commits and noise**: Automated merge commits (e.g., "Merge branch 'main' into ...") or trivial revert/bump noise should be excluded or folded so they do not clutter the task summary.
- **Noisy or repeated commit messages**: Multiple commits with identical or near-identical descriptions on the same day or across the requested window must be merged into one summarized task.
- **Unmapped contributor or project**: If the user asks about a contributor or project that has no linked GitHub repository, the extension should inform the user which mapping is missing and guide them to configure it.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Users MUST be able to store and update a GitHub access credential locally in their browser extension settings (never shared across users) to read commit history from private repositories they have access to.
- **FR-002**: Users MUST be able to link each project in the extension to one or more private GitHub repositories, with project-to-repository mappings shared across the team workspace.
- **FR-003**: Users MUST be able to associate a team member's name (e.g., "Rakesh") with their GitHub contributor identity (username, display name, or email) and their active projects, with contributor mappings shared across the team workspace.
- **FR-004**: System MUST parse dynamic relative and explicit date expressions from natural-language questions—including "today", "yesterday", "last 2 days", "last 3 days", "last N days", and "this week"—into exact start and end timestamps in the user's local timezone.
- **FR-005**: System MUST retrieve commit messages and commit dates from the repository's default branch (or a per-project configured branch, if specified) across all private GitHub repositories associated with the requested contributor's projects for the resolved date range.
- **FR-006**: System MUST filter retrieved commits to match the requested contributor (or all contributors if no specific person is named).
- **FR-007**: By default, System MUST combine retrieved GitHub commits with existing manual team updates for the same contributor and date range, deduplicating identical, near-identical, iterative/WIP commits, and overlapping manual entries before presenting the final summary.
- **FR-008**: When the user explicitly specifies a single source (e.g., only Git/GitHub commits or only manual updates), System MUST filter the summary to that requested source; otherwise, it MUST generate a unified, human-readable summary organized by project and/or date in the extension's chat/reporting interface.
- **FR-009**: System MUST clearly indicate when no commits exist for the requested contributor and date range, rather than inventing or repeating old tasks.
- **FR-010**: System MUST surface clear, actionable error messages when a repository cannot be accessed due to missing, expired, or insufficient GitHub permissions.

### Key Entities *(include if feature involves data)*

- **Project Repository Mapping**: Links an extension project to a private GitHub repository (owner, repository name, optional branch) and tracks its access status.
- **Contributor Identity**: Maps a team member's name (e.g., "Rakesh") to one or more GitHub author identifiers (username, commit author name, or email) and their assigned projects.
- **Commit Record**: Represents a retrieved GitHub commit containing commit message, author identifier, timestamp, and associated project.
- **Work Summary**: A deduplicated, human-readable aggregation of commit records for a contributor (or team) across a dynamic date window, grouped by project and/or date.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can ask a natural-language question about a contributor's work (e.g., "What did Rakesh work on today?" or "last 3 days") and receive a summarized response in under 10 seconds for up to 5 linked private repositories.
- **SC-002**: 100% of commits authored by the target contributor within the requested local-timezone date window are captured, and 0 commits outside that window are included.
- **SC-003**: Repeated or iterative commit messages describing the same task are consolidated so that duplicate task entries are eliminated from the final summary.
- **SC-004**: Users can configure private repository access and link a project repository in under 2 minutes without leaving the Chrome extension.

## Assumptions

- The user has contributor/read access to the private GitHub repositories they wish to query and can provide a GitHub access credential (such as a personal access token with repository read scope) within the extension.
- Queries without an explicit timeframe (e.g., "What did Rakesh work on?") default to "today" unless otherwise specified.
- Commit retrieval checks the repository's default branch (e.g., `main` or `master`) unless a specific branch is configured for that project; unmerged commits on other branches are excluded unless that branch is configured.
- Summarization and deduplication leverage the extension's existing AI reporting flow combined with deterministic pre-filtering of exact duplicates and merge commits.
