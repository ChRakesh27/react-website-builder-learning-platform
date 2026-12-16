import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const code = fs.readFileSync(path.join(__dirname, "..", "github.js"), "utf8");
const sandbox = {
  module: { exports: {} },
  exports: {},
  globalThis: {},
  fetch: globalThis.fetch,
  URLSearchParams,
  console
};
vm.runInNewContext(code, sandbox);
const gh = sandbox.module.exports;

test("normalizeGitHubRepo handles URLs, SSH, and owner/repo slugs", () => {
  assert.equal(gh.normalizeGitHubRepo("acme/web-app"), "acme/web-app");
  assert.equal(gh.normalizeGitHubRepo("https://github.com/acme/web-app"), "acme/web-app");
  assert.equal(gh.normalizeGitHubRepo("https://github.com/acme/web-app.git"), "acme/web-app");
  assert.equal(gh.normalizeGitHubRepo("git@github.com:acme/web-app.git"), "acme/web-app");
  assert.equal(gh.normalizeGitHubRepo("https://github.com/acme/web-app/tree/main"), "acme/web-app");
  assert.equal(gh.normalizeGitHubRepo("not-a-repo"), "");
  assert.equal(gh.normalizeGitHubRepo(""), "");
});

test("resolveDynamicDateRange resolves today, yesterday, last N days, and explicit ranges", () => {
  const fixedNow = new Date(2026, 11, 15, 19, 0, 0); // 2026-12-15 19:00 local

  const today = gh.resolveDynamicDateRange("What did Rakesh work on today?", fixedNow);
  assert.equal(today.periodLabel, "Today");
  assert.equal(today.matchedExplicitly, true);
  assert.equal(gh.formatLocalDate(today.dateFrom), "2026-12-15");
  assert.equal(gh.formatLocalDate(today.dateTo), "2026-12-15");

  const last2 = gh.resolveDynamicDateRange("Show commits for last 2 days", fixedNow);
  assert.equal(last2.periodLabel, "Last 2 days");
  assert.equal(gh.formatLocalDate(last2.dateFrom), "2026-12-14");
  assert.equal(gh.formatLocalDate(last2.dateTo), "2026-12-15");

  const last3 = gh.resolveDynamicDateRange("What did Rakesh do in the last 3 days?", fixedNow);
  assert.equal(last3.periodLabel, "Last 3 days");
  assert.equal(gh.formatLocalDate(last3.dateFrom), "2026-12-13");
  assert.equal(gh.formatLocalDate(last3.dateTo), "2026-12-15");

  const yesterday = gh.resolveDynamicDateRange("yesterday", fixedNow);
  assert.equal(yesterday.periodLabel, "Yesterday");
  assert.equal(gh.formatLocalDate(yesterday.dateFrom), "2026-12-14");
  assert.equal(gh.formatLocalDate(yesterday.dateTo), "2026-12-14");

  const explicit = gh.resolveDynamicDateRange("from 2026-12-01 to 2026-12-05", fixedNow);
  assert.equal(gh.formatLocalDate(explicit.dateFrom), "2026-12-01");
  assert.equal(gh.formatLocalDate(explicit.dateTo), "2026-12-05");
});

test("parseWorkQueryIntent detects contributor, sourceFilter, and assigned projects", () => {
  const state = {
    employees: [
      { id: "e1", name: "Rakesh Kumar", email: "rakesh@example.com", github_username: "rakesh-dev" },
      { id: "e2", name: "Priya", email: "priya@example.com", github_username: "priya-gh" }
    ],
    projects: [
      { id: "p1", name: "Website Builder", github_repo: "acme/website-builder" },
      { id: "p2", name: "Billing Service", github_repo: "acme/billing" }
    ],
    projectMembers: [{ project_id: "p1", employee_id: "e1" }]
  };

  const q1 = gh.parseWorkQueryIntent("What did Rakesh work on today?", state);
  assert.equal(q1.contributor.id, "e1");
  assert.equal(q1.sourceFilter, "both");
  assert.deepEqual(q1.targetProjects.map((p) => p.id), ["p1"]);

  const q2 = gh.parseWorkQueryIntent("What did Rakesh work on today only from GitHub?", state);
  assert.equal(q2.sourceFilter, "github");

  const q3 = gh.parseWorkQueryIntent("What did Rakesh work on today only manual updates?", state);
  assert.equal(q3.sourceFilter, "manual");
});

test("filterCommitsByContributor matches login, email, and name", () => {
  const emp = { name: "Rakesh Kumar", email: "rakesh@example.com", github_username: "rakesh-dev" };
  const commits = [
    { sha: "1", authorLogin: "rakesh-dev", authorName: "RK", authorEmail: "other@x.com" },
    { sha: "2", authorLogin: "", authorName: "Rakesh Kumar", authorEmail: "rk@x.com" },
    { sha: "3", authorLogin: "priya-gh", authorName: "Priya", authorEmail: "priya@example.com" }
  ];
  const matched = gh.filterCommitsByContributor(commits, emp);
  assert.deepEqual(matched.map((c) => c.sha), ["1", "2"]);
});

test("deduplicateWorkItems removes merge commits and collapses duplicate tasks", () => {
  const commits = [
    { title: "Merge branch 'main' into feature/auth", projectName: "Website Builder", date: "2026-12-15T10:00:00Z" },
    { title: "fix: login token refresh", projectName: "Website Builder", date: "2026-12-15T11:00:00Z" },
    { title: "wip: login token refresh", projectName: "Website Builder", date: "2026-12-15T11:30:00Z" },
    { title: "feat: add sidepanel export button", projectName: "Website Builder", date: "2026-12-15T12:00:00Z" }
  ];
  const manualUpdates = [
    { project: "Website Builder", tasks: "Login token refresh", timestamp: "2026-12-15T13:00:00Z" }
  ];

  const result = gh.deduplicateWorkItems(commits, manualUpdates);
  assert.equal(result.totalRawCommits, 3);
  assert.equal(result.totalDedupedTasks, 2);
  assert.equal(result.projects[0].tasks[0].count, 3);
  assert.deepEqual(Array.from(result.projects[0].tasks[0].sources).sort(), ["github", "manual"]);
});
