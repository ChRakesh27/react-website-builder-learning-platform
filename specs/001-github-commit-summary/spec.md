# Feature Specification: GitHub Commit Activity Summary

**Feature Branch**: `001-github-commit-summary`

**Created**: 2026-12-15

**Status**: Draft

**Input**: User description: "need to create new feture in chrome extension. i have github for each project, private repo, i'm the contributer for that, can i get the commit msgs respective date, like today, last 2 days, 3 day.... i need like dynamic if i ask what rakesh work on today, it should get the date from the github which rakesh working projects, it should give the responsvi, it should summaries and remove the dublicate tasks."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Ask About a Team Member's Recent GitHub Work (Priority: P1)

A user opens the Chrome extension and asks a natural-language question about what a specific team member worked on over a relative or specific timeframe (for example, "What did Rakesh work on today?" or "What did Rakesh do in the last 3 days?"). The extension identifies the team member, determines the requested date range, retrieves commit messages from all configured private project repositories that the member contributes to, removes duplicate or repetitive task entries, and presents a clean, summarized, responsive report grouped by project.

**Why this priority**: This is the core value proposition requested by the user—getting instant, deduplicated, summarized visibility into a contributor's actual work across private repositories through a simple dynamic question.

**Independent Test**: Can be fully tested by configuring at least one private repository and contributor identity, asking "What did [member] work on today?" (and "last 2 days" / "last 3 days"), and verifying that a deduplicated, project-grouped summary of matching commits is returned.

**Acceptance Scenarios**:

1. **Given** a team member has commits across two private project repositories today, **When** the user asks "What did Rakesh work on today?", **Then** the extension fetches today's commits authored by Rakesh from those repositories, removes duplicate tasks, and displays a concise summary grouped by project.
2. **Given** a team member made several repetitive commits for the same task (e.g., multiple "fix login bug" commits) in the last 3 days, **When** the user asks "What did Rakesh work on in the last 3 days?", **Then** the extension consolidates the repeated commits into a single summarized task entry without losing distinct work items.
3. **Given** a team member has no commits during the requested timeframe, **When** the user queries that timeframe, **Then** the extension clearly informs the user that no commit activity was found for that person in the selected period.

---

### User Story 2 - Configure Private Repository Access & Contributor Mapping (Priority: P2)

A user connects their GitHub account in the Chrome extension settings so the extension can read private repositories where the user is a contributor. The user can link repositories to projects and map team member names (such as "Rakesh") to their corresponding GitHub identities (username or commit author emails), so queries accurately match commits to the right person and project.

**Why this priority**: Private repositories cannot be accessed and natural-language names cannot be matched to commit authors without secure account connection and clear mapping.

**Independent Test**: Can be tested independently by entering valid GitHub access credentials in settings, verifying private repositories appear for selection, mapping a team member to a GitHub identity, and confirming the configuration persists across extension reloads.

**Acceptance Scenarios**:

1. **Given** the user has private repositories on GitHub where they are a contributor, **When** the user connects their GitHub account in the extension settings, **Then** the extension validates access and allows selecting or linking those private repositories to projects.
2. **Given** a team member commits using a GitHub username or email that differs from their display name, **When** the user maps the team member's name to their GitHub identity, **Then** subsequent queries for that team member accurately retrieve their commits.
3. **Given** invalid or expired GitHub credentials are provided, **When** the user tests or uses the connection, **Then** the extension displays a clear, actionable error message prompting the user to update their credentials.

---

### User Story 3 - Dynamic Timeframe & Responsive Summary View (Priority: P3)

A user can dynamically request commit summaries for any relative window ("today", "yesterday", "last 2 days", "last 3 days", "last 7 days", or any custom N-day range) or explicit date range, and view the summarized output in a responsive layout that adapts cleanly to the extension's popup or side panel without horizontal overflow or truncated text.

**Why this priority**: Supporting flexible date expressions and ensuring the summary is easy to read in a compact extension window makes daily standups and ad-hoc checks effortless.

**Independent Test**: Can be tested independently by issuing queries with different date expressions ("today", "last 2 days", "last 5 days", specific dates) and viewing the results in both narrow popup and wider panel sizes to confirm layout responsiveness.

**Acceptance Scenarios**:

1. **Given** the user asks for "today", "last 2 days", "last 3 days", or a custom number of days, **When** the extension processes the request, **Then** it calculates the exact start and end dates in the user's local timezone and fetches only commits within that window.
2. **Given** a summary contains multiple projects and task bullets, **When** viewed inside the extension popup or side panel, **Then** the content wraps cleanly, remains readable without horizontal scrolling, and allows copying or exporting the summary.

---

### Edge Cases

- What happens when a repository is private and the connected GitHub account loses access or permissions? The extension reports which repository could not be accessed while still returning summaries for accessible repositories.
- How does the system handle merge commits, empty messages, or trivial noise commits (e.g., "wip", "merge branch main")? Noise and merge commits are filtered or folded into meaningful task summaries so they do not clutter the report.
- What happens when a team member works across multiple branches in the same repository? Commits from the active/relevant branches are included without counting the same commit twice if it appears in multiple branches.
- What happens when the user asks about a name that is not yet mapped to any GitHub identity? The extension notifies the user that no GitHub mapping exists for that name and guides them to add it in settings.
- How are timezone boundaries handled for "today" or "last N days"? Date boundaries are evaluated against the user's local calendar day so "today" reflects commits made on the user's current local date.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST allow users to securely connect a GitHub account with access to private repositories where the user is a contributor.
- **FR-002**: System MUST allow users to associate one or more private GitHub repositories with projects and map team member names to one or more GitHub author identities (usernames or emails).
- **FR-003**: System MUST interpret natural-language queries asking about a team member's work for dynamic timeframes, including "today", "yesterday", "last N days" (e.g., last 2 days, last 3 days), and explicit dates.
- **FR-004**: System MUST retrieve commit messages and commit dates from all linked private repositories where the queried team member is an author within the resolved date range.
- **FR-005**: System MUST deduplicate identical, near-identical, or repetitive commit messages representing the same task (including the same commit appearing across branches) before presenting results.
- **FR-006**: System MUST generate a concise, human-readable summary of the deduplicated tasks grouped by project and date/timeframe.
- **FR-007**: System MUST render the commit summary in a responsive layout suited to the Chrome extension's popup and side-panel dimensions without horizontal overflow.
- **FR-008**: System MUST handle partial failures gracefully (e.g., one unreachable repository or rate limit) by informing the user of the issue while still displaying available results.

### Key Entities *(include if feature involves data)*

- **GitHub Connection**: Represents the user's authenticated GitHub access configuration, connection status, and accessible private repositories.
- **Project Repository Mapping**: Links a tracked project to one or more private GitHub repositories.
- **Contributor Identity**: Maps a team member's display name (e.g., "Rakesh") to their GitHub username(s) and/or commit author email(s).
- **Commit Activity Summary**: The processed output for a query, containing the target team member, resolved date range, per-project deduplicated task summaries, and source commit counts.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can ask a natural-language question for a team member and receive a deduplicated, project-grouped commit summary in under 5 seconds for up to 5 linked private repositories.
- **SC-002**: Duplicate or repetitive commit messages for the same task are consolidated so that summary bullet count is reduced without omitting distinct completed tasks (100% of distinct task themes preserved).
- **SC-003**: Dynamic date queries ("today", "last 2 days", "last 3 days", custom N days) resolve to the exact local calendar date boundaries with 100% accuracy.
- **SC-004**: Summary results render cleanly across extension popup and side-panel viewports with zero horizontal scrolling or clipped text.

## Assumptions

- The user has a GitHub account with contributor access (read permission for commits) to the target private repositories.
- Team members' commits are authored with consistent GitHub usernames or emails that can be mapped in settings or matched by name.
- Existing AI summarization and chat/report UI capabilities in the Chrome extension will be used to display the summarized commit responses.
- Date ranges default to the user's local timezone unless a specific timezone or UTC date is requested.
