/**
 * TeamPulse AI - Scheduled Daily Summary Popup
 * Opens on scheduled time/days, asks user to Continue, and displays today's
 * deduplicated GitHub commits, manual updates, and current-date tasks for all employees.
 */
(function () {
  "use strict";

  const SUPABASE_CONFIG = {
    url: "https://vdefjgkpoyfownsignym.supabase.co",
    key: "sb_publishable_CUBU_jEPAPFCYBhTpX2RYg_F17Qu8z6"
  };

  let latestMarkdown = "";

  document.addEventListener("DOMContentLoaded", () => {
    const now = new Date();
    const subEl = document.getElementById("dsDateSubtitle");
    if (subEl) {
      subEl.textContent = now.toLocaleDateString(undefined, {
        weekday: "long",
        year: "numeric",
        month: "short",
        day: "numeric"
      }) + " • " + now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }

    document.getElementById("btnContinueSummary")?.addEventListener("click", loadAndRenderSummary);
    document.getElementById("btnRefreshSummary")?.addEventListener("click", loadAndRenderSummary);
    document.getElementById("dsRangeSelect")?.addEventListener("change", loadAndRenderSummary);
    document.getElementById("dsSourceSelect")?.addEventListener("change", loadAndRenderSummary);
    document.getElementById("btnSnoozeSummary")?.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "SNOOZE_DAILY_SUMMARY", minutes: 15 }, () => window.close());
    });
    document.getElementById("btnDismissSummary")?.addEventListener("click", () => window.close());

    document.getElementById("btnCopySummary")?.addEventListener("click", async () => {
      if (!latestMarkdown) return;
      await navigator.clipboard.writeText(latestMarkdown);
      const btn = document.getElementById("btnCopySummary");
      if (btn) {
        btn.textContent = "✅ Copied!";
        setTimeout(() => { btn.textContent = "📋 Copy"; }, 1800);
      }
    });

    document.getElementById("btnDownloadSummary")?.addEventListener("click", () => {
      if (!latestMarkdown) return;
      const blob = new Blob([latestMarkdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `teampulse-daily-summary-${window.TeamPulseGitHub.formatLocalDate(new Date())}.md`;
      a.click();
      URL.revokeObjectURL(url);
    });
  });

  function loadLocalStorage() {
    return new Promise((resolve) => {
      chrome.storage.local.get([
        "teamUpdates",
        "cachedEmployees",
        "cachedProjects",
        "cachedTasks",
        "cachedProjectMembers",
        "supabaseSession",
        "githubToken",
        "githubProjectOverrides",
        "githubEmployeeOverrides"
      ], (data) => resolve(data));
    });
  }

  async function tryRefreshSupabase(data) {
    try {
      const token = data.supabaseSession?.access_token || SUPABASE_CONFIG.key;
      const headers = { apikey: SUPABASE_CONFIG.key, Authorization: `Bearer ${token}` };
      const [empRes, projRes, taskRes, pmRes] = await Promise.all([
        fetch(`${SUPABASE_CONFIG.url}/rest/v1/employees?select=*`, { headers }),
        fetch(`${SUPABASE_CONFIG.url}/rest/v1/projects?select=*`, { headers }),
        fetch(`${SUPABASE_CONFIG.url}/rest/v1/tasks?select=*`, { headers }),
        fetch(`${SUPABASE_CONFIG.url}/rest/v1/project_members?select=*`, { headers })
      ]);
      const employees = empRes.ok ? await empRes.json() : data.cachedEmployees || [];
      const projects = projRes.ok ? await projRes.json() : data.cachedProjects || [];
      const tasks = taskRes.ok ? await taskRes.json() : data.cachedTasks || [];
      const projectMembers = pmRes.ok ? await pmRes.json() : data.cachedProjectMembers || [];
      return { employees, projects, tasks, projectMembers };
    } catch {
      return {
        employees: data.cachedEmployees || [],
        projects: data.cachedProjects || [],
        tasks: data.cachedTasks || [],
        projectMembers: data.cachedProjectMembers || []
      };
    }
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function isSameLocalDay(isoOrDate, todayKey, gh) {
    if (!isoOrDate) return false;
    return gh.formatLocalDate(isoOrDate) === todayKey;
  }

  async function loadAndRenderSummary() {
    const gateEl = document.getElementById("confirmGate");
    const loadingEl = document.getElementById("loadingView");
    const summaryEl = document.getElementById("summaryView");
    const toolbarEl = document.getElementById("dsToolbar");

    gateEl?.classList.add("hidden");
    summaryEl?.classList.add("hidden");
    loadingEl?.classList.remove("hidden");

    try {
    const gh = window.TeamPulseGitHub;
    const raw = await loadLocalStorage();
    const synced = await tryRefreshSupabase(raw);

    const projOverrides = raw.githubProjectOverrides || {};
    const empOverrides = raw.githubEmployeeOverrides || {};

    const employees = (synced.employees || []).map((e) => ({
      ...e,
      github_username: e.github_username || empOverrides[String(e.id)]?.github_username || ""
    }));
    const projects = (synced.projects || []).map((p) => {
      const descMatch = String(p.description || "").match(/https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i);
      const fromDesc = descMatch ? gh.normalizeGitHubRepo(descMatch[0]) : "";
      return {
        ...p,
        github_repo: p.github_repo || projOverrides[String(p.id)]?.github_repo || fromDesc || "",
        github_branch: p.github_branch || projOverrides[String(p.id)]?.github_branch || ""
      };
    });
    const tasks = synced.tasks || [];
    const updates = raw.teamUpdates || [];
    const githubToken = raw.githubToken || "";

    const selectedRange = document.getElementById("dsRangeSelect")?.value || "today";
    const sourceFilter = document.getElementById("dsSourceSelect")?.value || "both"; // "both" | "github" | "manual"
    const todayRange = gh.resolveDynamicDateRange(selectedRange, new Date());
    const todayKey = gh.formatLocalDate(new Date());

    // 1. Fetch commits from all mapped repos (unless sourceFilter === "manual")
    const warnings = [];
    const allCommits = [];
    const repoProjects = projects.filter((p) => Boolean(gh.normalizeGitHubRepo(p.github_repo)));

    if (sourceFilter !== "manual") {
      if (repoProjects.length > 0 && !githubToken) {
        warnings.push("GitHub token is not configured in Settings — showing manual updates and tasks only.");
      } else if (repoProjects.length > 0) {
        const results = await Promise.all(
          repoProjects.map((proj) =>
            gh.fetchRepoCommits({
              token: githubToken,
              repo: proj.github_repo,
              branch: proj.github_branch || "",
              sinceIso: todayRange.dateFrom.toISOString(),
              untilIso: todayRange.dateTo.toISOString(),
              projectId: proj.id,
              projectName: proj.name
            })
          )
        );
        for (const r of results) {
          if (r.error) warnings.push(r.error.message);
          if (Array.isArray(r.commits)) allCommits.push(...r.commits);
        }
      }
    }

    // 2. Filter manual updates (unless sourceFilter === "github")
    const todayUpdates = sourceFilter === "github"
      ? []
      : updates.filter((u) => {
          const d = new Date(u.timestamp || u.date);
          return d >= todayRange.dateFrom && d <= todayRange.dateTo;
        });

    // 3. Filter current-date tasks (unless sourceFilter === "github")
    const currentDateTasks = sourceFilter === "github"
      ? []
      : tasks.filter((t) => {
          const status = (t.status || "to-do").toLowerCase();
          if (status !== "completed") return true;
          return isSameLocalDay(t.updated_at, todayKey, gh) ||
            isSameLocalDay(t.created_at, todayKey, gh) ||
            t.deadline === todayKey;
        });

    // 4. Group by employee
    const empSections = [];
    let totalUniqueUpdates = 0;
    let totalCurrentTasksShown = 0;
    const matchedShas = new Set();

    for (const emp of employees) {
      const empCommits = gh.filterCommitsByContributor(allCommits, emp);
      empCommits.forEach((c) => { if (c.sha) matchedShas.add(c.sha); });
      const empNameLower = (emp.name || "").trim().toLowerCase();
      const first = empNameLower.split(/\s+/)[0];

      const empUpdates = todayUpdates.filter((u) => {
        const m = (u.member || "").trim().toLowerCase();
        return m === empNameLower || (first.length >= 3 && m.includes(first));
      });

      const deduped = gh.deduplicateWorkItems(empCommits, empUpdates);
      totalUniqueUpdates += deduped.totalDedupedTasks;

      const empTasks = currentDateTasks.filter((t) => {
        const a = (t.assignee || "").trim().toLowerCase();
        return a && (a === empNameLower || (first.length >= 3 && a.includes(first)));
      });
      totalCurrentTasksShown += empTasks.length;

      empSections.push({
        employee: emp,
        deduped,
        empTasks,
        commitCount: empCommits.length
      });
    }

    const sourceLabel = sourceFilter === "github" ? "Only Git" : sourceFilter === "manual" ? "Only Manual" : "Both (Git + Manual)";
    const mdLines = [`# Daily Team Summary (${todayRange.periodLabel} • ${sourceLabel})`, ""];

    // Update metrics
    document.getElementById("mEmployees").textContent = String(employees.length);
    document.getElementById("mTasks").textContent = String(totalUniqueUpdates);
    document.getElementById("mCommits").textContent = String(allCommits.length);
    document.getElementById("mCurrentTasks").textContent = String(totalCurrentTasksShown);

    const warnEl = document.getElementById("dsWarnings");
    const uniqueWarnings = Array.from(new Set(warnings));
    if (uniqueWarnings.length > 0 && warnEl) {
      warnEl.innerHTML = uniqueWarnings.map((w) => `<div>⚠️ ${escapeHtml(w)}</div>`).join("");
      warnEl.classList.remove("hidden");
    } else {
      warnEl?.classList.add("hidden");
    }

    // Render employee cards + build Markdown
    const listEl = document.getElementById("dsEmployeeList");

    if (empSections.length === 0) {
      listEl.innerHTML = `<div class="ds-emp-card">No employees found in workspace. Sync with Supabase or add employees in the Manage tab.</div>`;
    } else {
      listEl.innerHTML = empSections.map((sec) => {
        const name = sec.employee.name;

        // Group updates/commits AND tasks together by Project (Employee -> Project -> Tasks)
        const projectMap = new Map();
        const ensureProj = (projName) => {
          const key = (projName || "General").trim();
          if (!projectMap.has(key)) {
            projectMap.set(key, { projectName: key, updates: [], tasks: [] });
          }
          return projectMap.get(key);
        };

        for (const p of sec.deduped.projects) {
          if (p.tasks.length === 0) continue;
          ensureProj(p.projectName).updates.push(...p.tasks);
        }

        for (const t of sec.empTasks) {
          const proj = projects.find((p) => String(p.id) === String(t.project_id));
          ensureProj(proj ? proj.name : "General").tasks.push(t);
        }

        const groupedProjects = Array.from(projectMap.values());
        const hasAny = groupedProjects.length > 0;

        const projHtml = groupedProjects.map((grp) => {
          const updateItems = grp.updates
            .map((t) => `<li>${escapeHtml(t.title)} <span class="ds-tag">${t.sources.join("+")}${t.count > 1 ? ` ×${t.count}` : ""}</span></li>`)
            .join("");
          const taskItems = grp.tasks
            .map((t) => `<li>${escapeHtml(t.title)} <span class="ds-tag">${escapeHtml(t.status || "to-do")}</span></li>`)
            .join("");
          return `<div class="ds-proj-block"><div class="ds-proj-name">📁 ${escapeHtml(grp.projectName)}</div><ul class="ds-list">${updateItems}${taskItems}</ul></div>`;
        }).join("");

        // Markdown (Employee -> Project -> Tasks)
        mdLines.push(`## ${name}`);
        if (!hasAny) {
          mdLines.push(`- No updates, commits, or active tasks for today.`);
        } else {
          for (const grp of groupedProjects) {
            mdLines.push(`**${grp.projectName}**`);
            let idx = 1;
            grp.updates.forEach((t) => mdLines.push(`${idx++}. ${t.title}`));
            grp.tasks.forEach((t) => mdLines.push(`${idx++}. ${t.title} [${t.status || "to-do"}]`));
          }
        }
        mdLines.push("");

        return `
          <div class="ds-emp-card">
            <div class="ds-emp-header">
              <div class="ds-emp-name">👤 ${escapeHtml(name)}</div>
              <div class="ds-emp-badge">${sec.deduped.totalDedupedTasks} updates • ${sec.empTasks.length} tasks</div>
            </div>
            ${hasAny ? projHtml : `<div style="font-size:12px; color:#64748b;">No updates, commits, or active tasks found for today.</div>`}
          </div>
        `;
      }).join("");
    }

    latestMarkdown = mdLines.join("\n");
    loadingEl?.classList.add("hidden");
    summaryEl?.classList.remove("hidden");
    toolbarEl?.classList.remove("hidden");
    } catch (err) {
      console.error("[TeamPulse Daily Summary] Error:", err);
      const warnEl = document.getElementById("dsWarnings");
      if (warnEl) {
        warnEl.innerHTML = `<div>⚠️ Failed to load summary: ${escapeHtml(err?.message || String(err))}</div>`;
        warnEl.classList.remove("hidden");
      }
      loadingEl?.classList.add("hidden");
      summaryEl?.classList.remove("hidden");
      toolbarEl?.classList.remove("hidden");
    }
  }
})();
