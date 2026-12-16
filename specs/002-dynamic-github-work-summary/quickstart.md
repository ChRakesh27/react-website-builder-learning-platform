# Quickstart Validation Guide: Dynamic GitHub Work Summary

**Feature**: `002-dynamic-github-work-summary`
**Date**: 2026-12-15

## Prerequisites

1. Google Chrome with Developer Mode enabled (`chrome://extensions`).
2. A GitHub Personal Access Token (PAT) with read access (`repo` scope or fine-grained `Contents: Read-only`) to at least one private repository.
3. Access to the TeamPulse AI workspace (Supabase session signed in via the **Manage** tab if editing shared project/employee mappings).

## Validation Scenarios

### Scenario 1: Configure Private GitHub Token & Project Mapping (US2)
1. Reload the `chrome-extension/` unpacked extension in `chrome://extensions`.
2. Open the extension side panel → **Settings** tab.
3. Enter your GitHub PAT in the **GitHub Personal Access Token** field and click **Test & Save** (verifies token is stored in `chrome.storage.local` only and connection succeeds).
4. Open the **Manage** tab → **Projects**, edit or create a project, enter its private repository (e.g., `org/project-repo`), optional branch, and save.
5. Open **Manage** → **Employees**, edit contributor (e.g., `Rakesh`), set **GitHub Username** (e.g., `rakesh-dev`), and save. Ensure Rakesh is assigned to the project.
6. **Expected**: Configuration saves without errors; repository access test succeeds.

### Scenario 2: Dynamic Date Queries & Deduplication (US1)
1. Open the **AI Reports** tab.
2. Ask: `"What did Rakesh work on today?"`
   - **Expected**: Extension fetches commits from Rakesh's mapped private repo(s) for today's local calendar day, combines with any manual updates from today, removes duplicate/WIP tasks, and displays a concise summary grouped by project.
3. Ask: `"What did Rakesh work on in the last 3 days?"`
   - **Expected**: Extension dynamically computes the 3-day local date window and summarizes Rakesh's deduplicated tasks across those 3 days.
4. Ask: `"What did Rakesh work on today only from GitHub?"` and `"What did Rakesh work on today only manual updates?"`
   - **Expected**: First query returns only GitHub commit tasks; second returns only manual updates.

### Scenario 3: Empty Activity & Permission Error Handling (US3)
1. Ask about a date range with no commits (e.g., `"What did Rakesh work on on 2020-01-01?"`).
   - **Expected**: Clear message stating no commits or updates were found for that period.
2. Temporarily enter an invalid repo name on a project and ask `"What did Rakesh work on today?"`.
   - **Expected**: Extension reports which repository could not be accessed while still summarizing any accessible repositories.
