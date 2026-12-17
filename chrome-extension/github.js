/**
 * TeamPulse AI - GitHub Integration, Dynamic Date Parsing & Task Deduplication
 * Works in both Chrome Extension browser context (window.TeamPulseGitHub) and Node.js tests (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TeamPulseGitHub = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const GITHUB_API_BASE = "https://api.github.com";

  function formatLocalDate(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    if (isNaN(d.getTime())) return "";
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  /**
   * Normalize a GitHub repo input ("owner/repo", "https://github.com/owner/repo.git", etc.)
   * into "owner/repo", or return "" if empty/invalid.
   */
  function normalizeGitHubRepo(input) {
    if (!input || typeof input !== "string") return "";
    let cleaned = input.trim();
    if (!cleaned) return "";

    cleaned = cleaned
      .replace(/^git@github\.com:/i, "")
      .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
      .replace(/\.git$/i, "")
      .replace(/^\/+|\/+$/g, "");

    // Keep only owner/repo if extra path segments like /tree/main were pasted
    const parts = cleaned.split("/").filter(Boolean);
    if (parts.length < 2) return "";
    const slug = `${parts[0]}/${parts[1]}`;
    return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug) ? slug : "";
  }

  function buildGitHubHeaders(token) {
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (token && token.trim()) {
      headers.Authorization = `Bearer ${token.trim()}`;
    }
    return headers;
  }

  /**
   * Validate a GitHub PAT and optionally a repository slug.
   */
  async function validateGitHubConnection(token, repoInput = "") {
    if (!token || !token.trim()) {
      return { ok: false, error: "MISSING_TOKEN", message: "Please enter a GitHub Personal Access Token." };
    }
    const headers = buildGitHubHeaders(token);
    const userRes = await fetch(`${GITHUB_API_BASE}/user`, { headers });
    if (userRes.status === 401) {
      return { ok: false, error: "INVALID_TOKEN", message: "GitHub token is invalid or expired." };
    }
    if (!userRes.ok) {
      return { ok: false, error: "GITHUB_ERROR", message: `GitHub API returned HTTP ${userRes.status}.` };
    }
    const userData = await userRes.json();

    const repo = normalizeGitHubRepo(repoInput);
    if (repoInput && !repo) {
      return { ok: false, error: "INVALID_REPO", message: "Repository must be in owner/repo format." };
    }
    if (repo) {
      const repoRes = await fetch(`${GITHUB_API_BASE}/repos/${repo}`, { headers });
      if (repoRes.status === 403 || repoRes.status === 404) {
        return {
          ok: false,
          error: "REPO_INACCESSIBLE",
          repo,
          message: `Cannot access ${repo}. Check repository name or token permissions.`
        };
      }
      if (!repoRes.ok) {
        return { ok: false, error: "GITHUB_ERROR", repo, message: `Failed to verify ${repo} (HTTP ${repoRes.status}).` };
      }
      const repoData = await repoRes.json();
      return {
        ok: true,
        login: userData.login,
        repo,
        defaultBranch: repoData.default_branch || "main"
      };
    }

    return { ok: true, login: userData.login };
  }

  /**
   * Fetch commits from a GitHub repository within [sinceIso, untilIso] on the default or configured branch.
   */
  async function fetchRepoCommits({
    token,
    repo,
    branch = "",
    sinceIso = "",
    untilIso = "",
    projectId = "",
    projectName = "",
    maxPages = 5
  }) {
    const normalizedRepo = normalizeGitHubRepo(repo);
    if (!normalizedRepo) {
      return {
        commits: [],
        error: { error: "INVALID_REPO", repo, message: `Invalid repository format: ${repo}` }
      };
    }
    if (!token || !token.trim()) {
      return {
        commits: [],
        error: { error: "MISSING_TOKEN", repo: normalizedRepo, message: "GitHub token is not configured in Settings." }
      };
    }

    const headers = buildGitHubHeaders(token);
    const allCommits = [];

    for (let page = 1; page <= maxPages; page++) {
      const params = new URLSearchParams({
        per_page: "100",
        page: String(page)
      });
      if (branch && branch.trim()) params.set("sha", branch.trim());
      if (sinceIso) params.set("since", sinceIso);
      if (untilIso) params.set("until", untilIso);

      const url = `${GITHUB_API_BASE}/repos/${normalizedRepo}/commits?${params.toString()}`;
      let res;
      try {
        res = await fetch(url, { headers });
      } catch (networkErr) {
        return {
          commits: allCommits,
          error: {
            error: "NETWORK_ERROR",
            repo: normalizedRepo,
            message: `Network error reaching GitHub for ${normalizedRepo}: ${networkErr.message}`
          }
        };
      }

      if (res.status === 401) {
        return {
          commits: [],
          error: { error: "INVALID_TOKEN", repo: normalizedRepo, message: "GitHub token is invalid or expired." }
        };
      }
      if (res.status === 403 || res.status === 404) {
        return {
          commits: [],
          error: {
            error: "REPO_INACCESSIBLE",
            repo: normalizedRepo,
            message: `Cannot access ${normalizedRepo}. Check repository name or token permissions.`
          }
        };
      }
      if (res.status === 409) {
        // Empty repository has 0 commits
        return { commits: [], error: null };
      }
      if (!res.ok) {
        return {
          commits: allCommits,
          error: {
            error: "GITHUB_ERROR",
            repo: normalizedRepo,
            message: `GitHub API error (${res.status}) for ${normalizedRepo}.`
          }
        };
      }

      const batch = await res.json();
      if (!Array.isArray(batch) || batch.length === 0) break;

      for (const item of batch) {
        const message = item.commit?.message || "";
        const title = message.split(/\r?\n/)[0].trim();
        const isoDate = item.commit?.author?.date || item.commit?.committer?.date || "";
        allCommits.push({
          sha: item.sha || "",
          shortSha: (item.sha || "").slice(0, 7),
          message,
          title,
          authorName: item.commit?.author?.name || "",
          authorEmail: item.commit?.author?.email || "",
          authorLogin: item.author?.login || "",
          date: isoDate,
          localDate: formatLocalDate(isoDate),
          projectId,
          projectName: projectName || normalizedRepo,
          repo: normalizedRepo,
          branch: branch && branch.trim() ? branch.trim() : "default",
          url: item.html_url || ""
        });
      }

      if (batch.length < 100) break;
    }

    // If no explicit branch was configured and the default branch has 0 commits in this window,
    // check other branches (e.g. dev, feature branches) and deduplicate by commit SHA.
    if (allCommits.length === 0 && (!branch || !branch.trim())) {
      try {
        const brRes = await fetch(`${GITHUB_API_BASE}/repos/${normalizedRepo}/branches?per_page=30`, { headers });
        if (brRes.ok) {
          const branches = await brRes.json();
          if (Array.isArray(branches) && branches.length > 1) {
            const seenShas = new Set();
            const branchResults = await Promise.all(
              branches.map(async (b) => {
                if (!b?.name) return [];
                const p = new URLSearchParams({ per_page: "50", page: "1", sha: b.name });
                if (sinceIso) p.set("since", sinceIso);
                if (untilIso) p.set("until", untilIso);
                try {
                  const r = await fetch(`${GITHUB_API_BASE}/repos/${normalizedRepo}/commits?${p.toString()}`, { headers });
                  if (!r.ok) return [];
                  const items = await r.json();
                  return Array.isArray(items) ? items.map((it) => ({ it, branchName: b.name })) : [];
                } catch {
                  return [];
                }
              })
            );
            for (const list of branchResults) {
              for (const { it, branchName } of list) {
                if (!it?.sha || seenShas.has(it.sha)) continue;
                seenShas.add(it.sha);
                const message = it.commit?.message || "";
                const title = message.split(/\r?\n/)[0].trim();
                const isoDate = it.commit?.author?.date || it.commit?.committer?.date || "";
                allCommits.push({
                  sha: it.sha,
                  shortSha: it.sha.slice(0, 7),
                  message,
                  title,
                  authorName: it.commit?.author?.name || "",
                  authorEmail: it.commit?.author?.email || "",
                  authorLogin: it.author?.login || "",
                  date: isoDate,
                  localDate: formatLocalDate(isoDate),
                  projectId,
                  projectName: projectName || normalizedRepo,
                  repo: normalizedRepo,
                  branch: branchName,
                  url: it.html_url || ""
                });
              }
            }
          }
        }
      } catch {
        // Ignore branch listing errors and return default-branch result
      }
    }

    return { commits: allCommits, error: null };
  }

  /**
   * Resolve dynamic relative and explicit date expressions in the user's local timezone.
   */
  function resolveDynamicDateRange(query, nowInput = new Date()) {
    const q = (query || "").toLowerCase();
    const now = new Date(nowInput.getTime());

    const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    const endOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

    // 1. Explicit "from YYYY-MM-DD to YYYY-MM-DD"
    const rangeMatch = q.match(/from\s+(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})/i);
    if (rangeMatch) {
      const dateFrom = new Date(`${rangeMatch[1]}T00:00:00`);
      const dateTo = new Date(`${rangeMatch[2]}T23:59:59.999`);
      return {
        dateFrom,
        dateTo,
        periodLabel: `${rangeMatch[1]} to ${rangeMatch[2]}`,
        matchedExplicitly: true
      };
    }

    // 2. Explicit single date "on YYYY-MM-DD" or standalone YYYY-MM-DD
    const singleDateMatch = q.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (singleDateMatch) {
      const dateFrom = new Date(`${singleDateMatch[1]}T00:00:00`);
      const dateTo = new Date(`${singleDateMatch[1]}T23:59:59.999`);
      return {
        dateFrom,
        dateTo,
        periodLabel: singleDateMatch[1],
        matchedExplicitly: true
      };
    }

    // 3. Dynamic "last N days" / "past N days" / "N days"
    const daysMatch = q.match(/(?:last|past)\s+(\d+)\s+days?\b|\b(\d+)\s+days?\b/);
    if (daysMatch) {
      const n = Math.max(1, Math.min(90, parseInt(daysMatch[1] || daysMatch[2], 10)));
      const fromDay = new Date(now);
      fromDay.setDate(now.getDate() - (n - 1));
      return {
        dateFrom: startOfDay(fromDay),
        dateTo: endOfDay(now),
        periodLabel: n === 1 ? "Today" : `Last ${n} days`,
        matchedExplicitly: true
      };
    }

    // 4. "yesterday"
    if (/\byesterday\b/.test(q)) {
      const y = new Date(now);
      y.setDate(now.getDate() - 1);
      return {
        dateFrom: startOfDay(y),
        dateTo: endOfDay(y),
        periodLabel: "Yesterday",
        matchedExplicitly: true
      };
    }

    // 5. "today"
    if (/\btoday\b/.test(q)) {
      return {
        dateFrom: startOfDay(now),
        dateTo: endOfDay(now),
        periodLabel: "Today",
        matchedExplicitly: true
      };
    }

    // 6. "last week"
    if (/\blast\s+week\b/.test(q)) {
      const day = now.getDay();
      const diffToThisMonday = day === 0 ? -6 : 1 - day;
      const thisMonday = new Date(now);
      thisMonday.setDate(now.getDate() + diffToThisMonday);
      const lastMonday = new Date(thisMonday);
      lastMonday.setDate(thisMonday.getDate() - 7);
      const lastSunday = new Date(lastMonday);
      lastSunday.setDate(lastMonday.getDate() + 6);
      return {
        dateFrom: startOfDay(lastMonday),
        dateTo: endOfDay(lastSunday),
        periodLabel: "Last Week",
        matchedExplicitly: true
      };
    }

    // 7. "this week" / "weekly" / "week"
    if (/\b(this\s+week|weekly|week)\b/.test(q)) {
      const day = now.getDay();
      const diffToMonday = day === 0 ? -6 : 1 - day;
      const monday = new Date(now);
      monday.setDate(now.getDate() + diffToMonday);
      return {
        dateFrom: startOfDay(monday),
        dateTo: endOfDay(now),
        periodLabel: "This Week",
        matchedExplicitly: true
      };
    }

    // Default: Today
    return {
      dateFrom: startOfDay(now),
      dateTo: endOfDay(now),
      periodLabel: "Today",
      matchedExplicitly: false
    };
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * Parse natural-language query for contributor, dynamic date range, source filter, and target projects.
   */
  function parseWorkQueryIntent(userQuery, appState, now = new Date()) {
    const query = (userQuery || "").trim();
    const qLower = query.toLowerCase();
    const employees = Array.isArray(appState?.employees) ? appState.employees : [];
    const projects = Array.isArray(appState?.projects) ? appState.projects : [];
    const projectMembers = Array.isArray(appState?.projectMembers) ? appState.projectMembers : [];

    // 1. Match contributor
    let contributor = null;
    for (const emp of employees) {
      const candidates = [emp.name, emp.github_username].filter(Boolean);
      for (const cand of candidates) {
        const clean = cand.trim().toLowerCase();
        if (clean.length < 2) continue;
        const re = new RegExp(`\\b${escapeRegex(clean)}\\b`, "i");
        if (re.test(query)) {
          contributor = emp;
          break;
        }
      }
      if (contributor) break;
    }
    // Fallback: match first name if full name didn't match
    if (!contributor) {
      for (const emp of employees) {
        const firstName = (emp.name || "").trim().split(/\s+/)[0];
        if (firstName && firstName.length >= 3) {
          const re = new RegExp(`\\b${escapeRegex(firstName)}\\b`, "i");
          if (re.test(query)) {
            contributor = emp;
            break;
          }
        }
      }
    }

    // 2. Date range
    const dateRange = resolveDynamicDateRange(query, now);

    // 3. Source filter ("both" default, "github" or "manual" if explicitly requested)
    let sourceFilter = "both";
    const mentionsGit = /\b(git|github|commit|commits|repo|repository)\b/i.test(qLower);
    const mentionsManual = /\b(manual|hourly\s+update|logged\s+update|standup)\b/i.test(qLower);
    const onlyGit =
      /\bonly\s+(?:from\s+)?(?:git|github|commits?)\b/i.test(qLower) ||
      /\b(?:git|github|commits?)\s+only\b/i.test(qLower) ||
      (mentionsGit && !mentionsManual && /\bfrom\s+(?:git|github)\b/i.test(qLower));
    const onlyManual =
      /\bonly\s+(?:from\s+)?manual\b/i.test(qLower) ||
      /\bmanual\s+(?:updates?\s+)?only\b/i.test(qLower) ||
      /\bwithout\s+(?:git|github)\b/i.test(qLower);

    if (onlyGit && !onlyManual) {
      sourceFilter = "github";
    } else if (onlyManual && !onlyGit) {
      sourceFilter = "manual";
    }

    // 4. Target projects
    let explicitProject = null;
    for (const p of projects) {
      if (p.name && qLower.includes(p.name.toLowerCase())) {
        explicitProject = p;
        break;
      }
    }

    let targetProjects = [];
    if (explicitProject) {
      targetProjects = [explicitProject];
    } else if (contributor) {
      const assignedIds = new Set(
        projectMembers
          .filter((pm) => String(pm.employee_id) === String(contributor.id))
          .map((pm) => String(pm.project_id))
      );
      if (assignedIds.size > 0) {
        targetProjects = projects.filter((p) => assignedIds.has(String(p.id)));
      } else {
        targetProjects = projects.filter((p) => Boolean(normalizeGitHubRepo(p.github_repo)));
      }
    } else {
      targetProjects = projects.filter((p) => Boolean(normalizeGitHubRepo(p.github_repo)));
    }

    const isWorkSummaryQuery =
      Boolean(contributor) ||
      mentionsGit ||
      dateRange.matchedExplicitly ||
      /\b(worked\s+on|work\s+summary|progress|report|tasks?|updates?|did\s+\w+\s+do)\b/i.test(qLower);

    return {
      contributor,
      dateRange,
      sourceFilter,
      targetProjects,
      explicitProject,
      isWorkSummaryQuery
    };
  }

  /**
   * Filter commits to those authored by the given employee.
   */
  function filterCommitsByContributor(commits, employee) {
    if (!employee) return commits;
    const targets = new Set();
    if (employee.github_username) targets.add(employee.github_username.trim().toLowerCase());
    if (employee.email) targets.add(employee.email.trim().toLowerCase());
    if (employee.name) targets.add(employee.name.trim().toLowerCase());

    const nameParts = (employee.name || "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((p) => p.length >= 3);

    return commits.filter((c) => {
      const login = (c.authorLogin || "").trim().toLowerCase();
      const authorName = (c.authorName || "").trim().toLowerCase();
      const authorEmail = (c.authorEmail || "").trim().toLowerCase();

      if (login && targets.has(login)) return true;
      if (authorEmail && targets.has(authorEmail)) return true;
      if (authorName && targets.has(authorName)) return true;

      for (const part of nameParts) {
        if (login === part || login.startsWith(part) || (part.length >= 4 && login.includes(part))) return true;
        if (authorEmail && authorEmail.split("@")[0].includes(part)) return true;
        if (authorName && new RegExp(`\\b${escapeRegex(part)}\\b`, "i").test(authorName)) return true;
      }
      return false;
    });
  }

  function isNoiseCommit(title) {
    if (!title) return true;
    const t = title.trim();
    if (!t) return true;
    return /^merge\s+(branch|pull request|remote-tracking|tag)\b/i.test(t);
  }

  function normalizeTaskText(text) {
    return (text || "")
      .toLowerCase()
      .replace(/^\[?(wip|fixup|squash|feat|fix|chore|refactor|docs|style|test|build|ci)\]?[:!\-\s]+/i, "")
      .replace(/\bwip\b/gi, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  /**
   * Deduplicate GitHub commits and manual updates per project.
   */
  function deduplicateWorkItems(commits = [], manualUpdates = []) {
    const projectMap = new Map();

    const ensureProject = (projectName) => {
      const key = (projectName || "General").trim() || "General";
      if (!projectMap.has(key)) {
        projectMap.set(key, {
          projectName: key,
          tasks: [],
          commitCount: 0,
          manualCount: 0
        });
      }
      return projectMap.get(key);
    };

    const addEntry = (projectName, rawTitle, source, dateStr) => {
      const cleanedTitle = (rawTitle || "").trim();
      if (!cleanedTitle) return;
      const bucket = ensureProject(projectName);
      const norm = normalizeTaskText(cleanedTitle);
      if (!norm) return;

      // Find existing exact or substring-equivalent task in the same project
      const existing = bucket.tasks.find((t) => {
        if (t._norm === norm) return true;
        if (t._norm.length >= 12 && norm.length >= 12) {
          return t._norm.includes(norm) || norm.includes(t._norm);
        }
        return false;
      });

      if (existing) {
        existing.count += 1;
        if (!existing.sources.includes(source)) existing.sources.push(source);
        if (dateStr && !existing.dates.includes(dateStr)) existing.dates.push(dateStr);
        // Prefer the more descriptive (longer) title
        if (cleanedTitle.length > existing.title.length) {
          existing.title = cleanedTitle;
          existing._norm = norm;
        }
      } else {
        bucket.tasks.push({
          title: cleanedTitle,
          _norm: norm,
          sources: [source],
          count: 1,
          dates: dateStr ? [dateStr] : []
        });
      }
    };

    let totalRawCommits = 0;
    for (const c of commits) {
      if (isNoiseCommit(c.title)) continue;
      totalRawCommits += 1;
      const bucket = ensureProject(c.projectName || c.repo);
      bucket.commitCount += 1;
      addEntry(c.projectName || c.repo, c.title, "github", c.localDate || formatLocalDate(c.date));
    }

    for (const u of manualUpdates) {
      const bucket = ensureProject(u.project);
      bucket.manualCount += 1;
      const dateStr = formatLocalDate(u.timestamp || u.date);
      const parts = String(u.tasks || "")
        .split(/\r?\n|;\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const part of parts) {
        addEntry(u.project, part, "manual", dateStr);
      }
    }

    const projects = Array.from(projectMap.values()).map((p) => ({
      projectName: p.projectName,
      commitCount: p.commitCount,
      manualCount: p.manualCount,
      tasks: p.tasks.map(({ title, sources, count, dates }) => ({ title, sources, count, dates }))
    }));

    const totalDedupedTasks = projects.reduce((sum, p) => sum + p.tasks.length, 0);

    return {
      projects,
      totalRawCommits,
      totalDedupedTasks
    };
  }

  return {
    formatLocalDate,
    normalizeGitHubRepo,
    validateGitHubConnection,
    fetchRepoCommits,
    resolveDynamicDateRange,
    parseWorkQueryIntent,
    filterCommitsByContributor,
    deduplicateWorkItems
  };
});
