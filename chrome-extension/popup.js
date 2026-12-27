// TeamPulse AI - Main Extension Popup Logic
// Hourly Reminders, Conversational AI Memory, Live Supabase Sync, and Dynamic Reports

const SUPABASE_CONFIG = {
  url: "https://vdefjgkpoyfownsignym.supabase.co",
  key: "sb_publishable_CUBU_jEPAPFCYBhTpX2RYg_F17Qu8z6"
};

const OPENROUTER_DEFAULT_KEY = "";
const OPENROUTER_DEFAULT_MODEL = "openrouter/auto";

// Application State
let appState = {
  updates: [],
  chatHistory: [], // Persistent conversation memory
  employees: [],
  projects: [],
  tasks: [],
  subtasks: [],
  projectMembers: [],
  session: null,
  reminderInterval: 60,
  notificationsEnabled: true,
  aiProvider: "openrouter",
  apiKey: OPENROUTER_DEFAULT_KEY,
  aiModel: OPENROUTER_DEFAULT_MODEL,
  backendUrl: "http://localhost:5000",
  kbDocs: [],
  pendingChatAttachment: null,
  githubToken: "",
  githubUsernameSelf: "",
  githubProjectOverrides: {},
  githubEmployeeOverrides: {},
  activeFilterProject: "all",
  activeDatePreset: "this_week",
  filterDateFrom: "",
  filterDateTo: ""
};

// Initialization
document.addEventListener("DOMContentLoaded", async () => {
  await loadState();
  initTabs();
  initAlarmStatus();
  initFilterControls();
  initChatForm();
  initChatDragAndDrop();
  initLogForm();
  initHistoryView();
  initManageView();
  initKnowledgeBase();
  initSettings();

  // Render restored chat memory
  renderChatHistory();

  // Sync Live Data from Supabase
  await syncSupabaseData();

  // Clear pending badge if user opened extension
  chrome.runtime.sendMessage({ type: "CLEAR_BADGE" });
});

function extractGitHubRepoFromText(text) {
  if (!text || !window.TeamPulseGitHub) return "";
  const m = String(text).match(/https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i);
  return m ? window.TeamPulseGitHub.normalizeGitHubRepo(m[0]) : "";
}

function mergeProjectGitHubOverrides(projects = []) {
  const overrides = appState.githubProjectOverrides || {};
  return projects.map((p) => {
    const ov = overrides[String(p.id)] || {};
    return {
      ...p,
      github_repo: p.github_repo || ov.github_repo || extractGitHubRepoFromText(p.description) || "",
      github_branch: p.github_branch || ov.github_branch || ""
    };
  });
}

function mergeEmployeeGitHubOverrides(employees = []) {
  const overrides = appState.githubEmployeeOverrides || {};
  return employees.map((e) => {
    const ov = overrides[String(e.id)] || {};
    return {
      ...e,
      github_username: e.github_username || ov.github_username || ""
    };
  });
}

// Load state from chrome.storage.local
async function loadState() {
  return new Promise((resolve) => {
    chrome.storage.local.get([
      "teamUpdates",
      "chatHistory",
      "cachedEmployees",
      "cachedProjects",
      "cachedTasks",
      "cachedSubtasks",
      "cachedProjectMembers",
      "supabaseSession",
      "reminderInterval",
      "notificationsEnabled",
      "aiProvider",
      "apiKey",
      "aiModel",
      "backendUrl",
      "githubToken",
      "githubUsernameSelf",
      "githubProjectOverrides",
      "githubEmployeeOverrides"
    ], (data) => {
      appState.updates = data.teamUpdates || [];
      appState.chatHistory = data.chatHistory || [];
      appState.githubToken = data.githubToken || "";
      appState.githubUsernameSelf = data.githubUsernameSelf || "";
      appState.githubProjectOverrides = data.githubProjectOverrides || {};
      appState.githubEmployeeOverrides = data.githubEmployeeOverrides || {};
      appState.employees = mergeEmployeeGitHubOverrides(data.cachedEmployees || []);
      appState.projects = mergeProjectGitHubOverrides(data.cachedProjects || []);
      appState.tasks = data.cachedTasks || [];
      appState.subtasks = data.cachedSubtasks || [];
      appState.projectMembers = data.cachedProjectMembers || [];
      appState.session = data.supabaseSession || null;
      const parsedInterval = parseInt(data.reminderInterval, 10);
      appState.reminderInterval = data.reminderInterval !== undefined && !isNaN(parsedInterval)
        ? parsedInterval
        : 60;
      appState.notificationsEnabled = data.notificationsEnabled !== false;
      appState.aiProvider = data.aiProvider || "openrouter";
      appState.apiKey = data.apiKey || OPENROUTER_DEFAULT_KEY;
      appState.aiModel = data.aiModel || OPENROUTER_DEFAULT_MODEL;
      appState.backendUrl = (data.backendUrl || "http://localhost:5000").replace(/\/+$/, "");

      updateProjectDropdowns();
      updateEmployeeDatalists();
      updateHistoryCount();
      resolve();
    });
  });
}

function saveChatHistory() {
  chrome.storage.local.set({ chatHistory: appState.chatHistory });
}

// -------------------------------------------------------------
// 1. LIVE SUPABASE WORKSPACE SYNC
// -------------------------------------------------------------
function getSupabaseHeaders(extra = {}) {
  const token = appState.session?.access_token || SUPABASE_CONFIG.key;
  return {
    "apikey": SUPABASE_CONFIG.key,
    "Authorization": `Bearer ${token}`,
    ...extra
  };
}

async function ensureValidSession() {
  if (!appState.session?.access_token) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (appState.session.expires_at && appState.session.expires_at - 60 > nowSec) {
    return appState.session;
  }
  if (!appState.session.refresh_token) return appState.session;

  try {
    const res = await fetch(`${SUPABASE_CONFIG.url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: {
        "apikey": SUPABASE_CONFIG.key,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ refresh_token: appState.session.refresh_token })
    });
    if (res.ok) {
      const refreshed = await res.json();
      appState.session = {
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token || appState.session.refresh_token,
        user: refreshed.user || appState.session.user,
        expires_at: refreshed.expires_at || (nowSec + (refreshed.expires_in || 3600))
      };
      chrome.storage.local.set({ supabaseSession: appState.session });
      return appState.session;
    }
  } catch (err) {
    console.warn("[TeamPulse] Token refresh failed:", err);
  }
  return appState.session;
}

async function syncSupabaseData() {
  const statsEl = document.getElementById("workspaceStats");
  const dbDot = document.getElementById("dbDot");
  const btnSync = document.getElementById("btnSyncDb");

  if (statsEl) statsEl.textContent = "Syncing with Supabase...";
  if (btnSync) btnSync.classList.add("loading");

  try {
    await ensureValidSession();
    const headers = getSupabaseHeaders();

    const [empRes, projRes, taskRes, subRes, pmRes] = await Promise.all([
      fetch(`${SUPABASE_CONFIG.url}/rest/v1/employees?select=*&order=created_at.desc`, { headers }),
      fetch(`${SUPABASE_CONFIG.url}/rest/v1/projects?select=*&order=created_at.desc`, { headers }),
      fetch(`${SUPABASE_CONFIG.url}/rest/v1/tasks?select=*&order=created_at.desc`, { headers }),
      fetch(`${SUPABASE_CONFIG.url}/rest/v1/subtasks?select=*&order=created_at.desc`, { headers }),
      fetch(`${SUPABASE_CONFIG.url}/rest/v1/project_members?select=*`, { headers })
    ]);

    if (empRes.ok) {
      const emps = await empRes.json();
      if (Array.isArray(emps)) appState.employees = mergeEmployeeGitHubOverrides(emps);
    }
    if (projRes.ok) {
      const projs = await projRes.json();
      if (Array.isArray(projs)) appState.projects = mergeProjectGitHubOverrides(projs);
    }
    if (taskRes.ok) {
      const tasks = await taskRes.json();
      if (Array.isArray(tasks)) appState.tasks = tasks;
    }
    if (subRes.ok) {
      const subs = await subRes.json();
      if (Array.isArray(subs)) appState.subtasks = subs;
    }
    if (pmRes.ok) {
      const pms = await pmRes.json();
      if (Array.isArray(pms)) appState.projectMembers = pms;
    }

    chrome.storage.local.set({
      cachedEmployees: appState.employees,
      cachedProjects: appState.projects,
      cachedTasks: appState.tasks,
      cachedSubtasks: appState.subtasks,
      cachedProjectMembers: appState.projectMembers
    });

    if (statsEl) {
      statsEl.textContent = `🟢 ${appState.employees.length} Members | ${appState.projects.length} Projects | ${appState.tasks.length} Tasks`;
    }
    if (dbDot) dbDot.style.background = "#10b981";

    updateProjectDropdowns();
    updateEmployeeDatalists();
    if (typeof renderManageList === "function") renderManageList();
  } catch (err) {
    console.warn("[TeamPulse] Supabase sync failed, using cached data:", err);
    if (statsEl) {
      statsEl.textContent = `🟡 Offline (${appState.employees.length} Members, ${appState.projects.length} Projects)`;
    }
    if (dbDot) dbDot.style.background = "#f59e0b";
  } finally {
    if (btnSync) btnSync.classList.remove("loading");
  }
}

function updateProjectDropdowns() {
  const filterSelect = document.getElementById("filterProject");
  const datalist = document.getElementById("projectSuggestions");
  if (!filterSelect) return;

  const projectNames = new Set();
  appState.projects.forEach(p => { if (p.name) projectNames.add(p.name); });
  appState.updates.forEach(u => { if (u.project) projectNames.add(u.project); });

  const sortedList = Array.from(projectNames).sort();
  const currentVal = filterSelect.value || "all";

  filterSelect.innerHTML = `<option value="all">All Projects</option>` +
    sortedList.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join("");
  filterSelect.value = sortedList.includes(currentVal) ? currentVal : "all";

  if (datalist) {
    datalist.innerHTML = sortedList.map(p => `<option value="${escapeHtml(p)}">`).join("");
  }
}

function updateEmployeeDatalists() {
  const logMemberInput = document.getElementById("logMember");
  let memberDatalist = document.getElementById("memberSuggestions");
  if (!memberDatalist && logMemberInput) {
    memberDatalist = document.createElement("datalist");
    memberDatalist.id = "memberSuggestions";
    document.body.appendChild(memberDatalist);
    logMemberInput.setAttribute("list", "memberSuggestions");
  }

  if (memberDatalist) {
    const names = appState.employees.map(e => e.name).filter(Boolean);
    memberDatalist.innerHTML = names.map(n => `<option value="${escapeHtml(n)}">`).join("");
  }
}

// -------------------------------------------------------------
// 2. TABS MANAGEMENT
// -------------------------------------------------------------
function initTabs() {
  const tabs = document.querySelectorAll(".nav-tab");
  tabs.forEach(tab => {
    tab.addEventListener("click", () => {
      tabs.forEach(t => t.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach(p => p.classList.remove("active"));

      tab.classList.add("active");
      const targetPane = document.getElementById(tab.dataset.tab);
      if (targetPane) targetPane.classList.add("active");

      if (tab.dataset.tab === "tab-history") {
        renderHistoryList();
      }
    });
  });

  const btnSyncDb = document.getElementById("btnSyncDb");
  if (btnSyncDb) {
    btnSyncDb.addEventListener("click", () => {
      syncSupabaseData().then(() => showToast("Workspace synced with Supabase!"));
    });
  }
}

// -------------------------------------------------------------
// 3. HOURLY ALARM & STATUS BAR
// -------------------------------------------------------------
function initAlarmStatus() {
  const badgeEl = document.getElementById("alarmStatusBadge");
  const countdownEl = document.getElementById("alarmCountdown");
  const quickTestBtn = document.getElementById("btnQuickTest");

  function refreshAlarmInfo() {
    if (appState.reminderInterval <= 0) {
      if (countdownEl) countdownEl.textContent = "Off";
      if (badgeEl) badgeEl.classList.add("off");
      return;
    }

    if (badgeEl) badgeEl.classList.remove("off");
    chrome.runtime.sendMessage({ type: "GET_ALARM_STATUS" }, (response) => {
      if (response && response.alarm) {
        const remainingMs = response.alarm.scheduledTime - Date.now();
        if (remainingMs > 0) {
          const remainingMins = Math.ceil(remainingMs / (1000 * 60));
          countdownEl.textContent = `Next in ${remainingMins}m`;
        } else {
          countdownEl.textContent = `Due now`;
        }
      } else {
        countdownEl.textContent = `${appState.reminderInterval}m cycle`;
      }
    });
  }

  refreshAlarmInfo();
  setInterval(refreshAlarmInfo, 30000);

  if (quickTestBtn) {
    quickTestBtn.addEventListener("click", () => {
      playChimeSound();
      chrome.runtime.sendMessage({ type: "TRIGGER_TEST_REMINDER" }, () => {
        showToast("⏰ Hourly check-in notification & popup window triggered!");
      });
    });
  }
}

// -------------------------------------------------------------
// 4. FILTER CONTROLS & CHIPS & CLEAR CHAT
// -------------------------------------------------------------
function initFilterControls() {
  const btnClearChat = document.getElementById("btnClearChat");

  document.querySelectorAll(".chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const query = chip.dataset.query;
      document.getElementById("chatInput").value = query;
      document.getElementById("chatForm").dispatchEvent(new Event("submit"));
    });
  });

  if (btnClearChat) {
    btnClearChat.addEventListener("click", () => {
      appState.chatHistory = [];
      saveChatHistory();
      renderChatHistory();
      showToast("Conversation memory cleared.");
    });
  }
}

// -------------------------------------------------------------
// 5. CONVERSATION MEMORY & KEYBOARD SHORTCUTS
// -------------------------------------------------------------
function renderChatHistory() {
  const container = document.getElementById("chatMessages");
  if (!container) return;

  if (appState.chatHistory.length === 0) {
    container.innerHTML = `
      <div class="chat-message assistant">
        <div class="avatar-bot">AI</div>
        <div class="bubble">
          <div class="bubble-header">
            <strong>TeamPulse Agent</strong>
            <span class="bubble-time">Just now</span>
          </div>
          <p>Hello! I am your AI Team Reporting Agent. I memorize our conversation, track your team's hourly updates, and generate reports on demand.</p>
          <p class="bubble-tip">💡 You can ask me:</p>
          <ul class="bubble-list">
            <li><em>"How many members are there?"</em></li>
            <li><em>"What is status of atloom project?"</em></li>
            <li><em>"What are task done and pending?"</em> (Follow-up memory supported!)</li>
            <li><em>"Generate weekly report"</em></li>
          </ul>
        </div>
      </div>
    `;
    return;
  }

  container.innerHTML = "";
  appState.chatHistory.forEach(msg => {
    if (msg.role === "user") {
      appendUserBubble(msg.content, msg.time, false);
    } else if (msg.isReport && msg.reportData) {
      appendAssistantReportBubble(msg.reportData, msg.time, false);
    } else {
      appendAssistantBubble(msg.content, msg.time, false, msg.rawContent || "");
    }
  });

  container.scrollTop = container.scrollHeight;
}

function initChatForm() {
  const form = document.getElementById("chatForm");
  const input = document.getElementById("chatInput");

  // ENTER to submit, SHIFT+ENTER for newline
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault(); // Stop newline
      form.dispatchEvent(new Event("submit"));
    }
  });

  // Auto-resize textarea height
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 100) + "px";
  });

  initVoiceInput(input);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const attachedFile = appState.pendingChatAttachment;
    let query = input.value.trim();
    if (!query && attachedFile) {
      query = `Analyze and summarize "${attachedFile.filename}".`;
    }
    if (!query) return;

    input.value = "";
    input.style.height = "auto"; // Reset height
    clearChatAttachment();

    const displayQuery = attachedFile
      ? `📎 [${attachedFile.filename}] ${query}`
      : query;

    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    // Save to conversation memory
    appState.chatHistory.push({
      role: "user",
      content: displayQuery,
      time: nowTime
    });
    saveChatHistory();
    appendUserBubble(displayQuery, nowTime, true);

    const container = document.getElementById("chatMessages");
    container.scrollTop = container.scrollHeight;

    const thinkingId = appendThinkingBubble();

    try {
      const response = await processUserQuery(query, attachedFile);
      removeThinkingBubble(thinkingId);

      if (response.isReport) {
        appState.chatHistory.push({
          role: "assistant",
          content: response.markdownBody || response.title,
          isReport: true,
          reportData: response,
          time: nowTime
        });
        saveChatHistory();
        appendAssistantReportBubble(response, nowTime, true);
      } else {
        appState.chatHistory.push({
          role: "assistant",
          content: response.text,
          rawContent: response.rawContent || response.text,
          time: nowTime
        });
        saveChatHistory();
        appendAssistantBubble(response.text, nowTime, true, response.rawContent || "");
      }
    } catch (err) {
      console.error("[TeamPulse] Error processing query:", err);
      removeThinkingBubble(thinkingId);
      const fallback = await answerWithSmartEngine(query);
      if (fallback.isReport) {
        appendAssistantReportBubble(fallback, nowTime, true);
      } else {
        appendAssistantBubble(fallback.text, nowTime, true, fallback.rawContent || "");
      }
    }

    container.scrollTop = container.scrollHeight;
  });
}

function initVoiceInput(input) {
  const micBtn = document.getElementById("btnVoiceChat");
  if (!micBtn || !input) return;

  // When opened in a full extension tab (?grantMic=1), request Chrome's mic permission prompt
  if (window.location.search.includes("grantMic=1") && navigator.mediaDevices?.getUserMedia) {
    navigator.mediaDevices.getUserMedia({ audio: true })
      .then((stream) => {
        stream.getTracks().forEach(t => t.stop());
        showToast("✅ Microphone enabled! You can close this tab and use Voice Input.");
      })
      .catch(() => {
        showToast("🎤 Please click Allow on the microphone prompt or check Chrome Site Settings.");
      });
  }

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    micBtn.title = "Speech-to-Text not supported in this browser";
    micBtn.style.opacity = "0.45";
    micBtn.addEventListener("click", () => {
      showToast("⚠️ Speech-to-Text is not supported in this browser.");
    });
    return;
  }

  let recognition = null;
  let isListening = false;
  let baseText = "";

  const stopListening = () => {
    isListening = false;
    micBtn.classList.remove("listening");
    micBtn.title = "Voice Input (Speech-to-Text)";
    if (recognition) {
      try { recognition.stop(); } catch (_) {}
    }
  };

  micBtn.addEventListener("click", () => {
    if (isListening) {
      stopListening();
      return;
    }

    recognition = new SpeechRecognition();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = true;
    recognition.continuous = false;

    baseText = input.value.trim();
    isListening = true;
    micBtn.classList.add("listening");
    micBtn.title = "Listening... Click to stop";

    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      const combined = baseText ? `${baseText} ${transcript.trim()}` : transcript.trim();
      input.value = combined;
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 100) + "px";
    };

    recognition.onerror = (event) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        if (!window.location.search.includes("grantMic=1") && chrome?.tabs?.create && chrome?.runtime?.getURL) {
          showToast("🎤 Opening tab to grant microphone permission...");
          chrome.tabs.create({ url: chrome.runtime.getURL("popup.html?grantMic=1") });
        } else {
          showToast("🎤 Microphone permission denied. Please allow Microphone in Chrome Site Settings for this extension.");
        }
      } else if (event.error !== "aborted" && event.error !== "no-speech") {
        showToast(`🎤 Voice error: ${event.error}`);
      }
      stopListening();
    };

    recognition.onend = () => {
      stopListening();
      input.focus();
    };

    try {
      recognition.start();
    } catch (err) {
      stopListening();
      showToast(`🎤 Could not start voice input: ${err.message}`);
    }
  });
}

// -------------------------------------------------------------
// 6. QUERY PROCESSOR WITH CONVERSATION CONTEXT & CRUD ACTIONS
// -------------------------------------------------------------
async function fetchGitHubWorkForQuery(userQuery) {
  const gh = window.TeamPulseGitHub;
  if (!gh) return null;

  const intent = gh.parseWorkQueryIntent(userQuery, appState);
  if (!intent.isWorkSummaryQuery) return null;

  const { contributor, dateRange, sourceFilter, targetProjects, explicitProject } = intent;

  // 1. Filter manual updates when sourceFilter !== "github"
  let filteredManualUpdates = [];
  if (sourceFilter !== "github") {
    filteredManualUpdates = appState.updates.filter((u) => {
      const itemDate = new Date(u.timestamp || u.date);
      if (dateRange.dateFrom && itemDate < dateRange.dateFrom) return false;
      if (dateRange.dateTo && itemDate > dateRange.dateTo) return false;
      if (explicitProject && u.project?.toLowerCase() !== explicitProject.name.toLowerCase()) return false;
      if (contributor) {
        const m = (u.member || "").trim().toLowerCase();
        const empName = (contributor.name || "").trim().toLowerCase();
        const first = empName.split(/\s+/)[0];
        if (m !== empName && !(first.length >= 3 && m.includes(first))) return false;
      }
      return true;
    });
  }

  // 2. Fetch GitHub commits when sourceFilter !== "manual"
  const warnings = [];
  let filteredCommits = [];
  const repoProjects = targetProjects.filter((p) => Boolean(gh.normalizeGitHubRepo(p.github_repo)));

  if (sourceFilter !== "manual") {
    if (repoProjects.length === 0) {
      if (sourceFilter === "github") {
        warnings.push("No projects have a GitHub repository linked yet. Add a repository in the Manage → Projects tab.");
      }
    } else if (!appState.githubToken) {
      warnings.push("GitHub token is not configured in Settings; private repository commits could not be fetched.");
    } else {
      const results = await Promise.all(
        repoProjects.map((proj) =>
          gh.fetchRepoCommits({
            token: appState.githubToken,
            repo: proj.github_repo,
            branch: proj.github_branch || "",
            sinceIso: dateRange.dateFrom.toISOString(),
            untilIso: dateRange.dateTo.toISOString(),
            projectId: proj.id,
            projectName: proj.name
          })
        )
      );

      const allCommits = [];
      for (const res of results) {
        if (res.error) {
          warnings.push(res.error.message);
        }
        if (Array.isArray(res.commits)) {
          allCommits.push(...res.commits);
        }
      }
      filteredCommits = gh.filterCommitsByContributor(allCommits, contributor);
    }
  }

  const deduped = gh.deduplicateWorkItems(filteredCommits, filteredManualUpdates);

  return {
    intent,
    commits: filteredCommits,
    manualUpdates: filteredManualUpdates,
    deduped,
    warnings: Array.from(new Set(warnings))
  };
}

function formatGitHubWorkMarkdown(githubWork) {
  const { intent, deduped, warnings } = githubWork;
  const who = intent.contributor ? intent.contributor.name : "Team";
  const sourceLabel =
    intent.sourceFilter === "github"
      ? "GitHub Commits Only"
      : intent.sourceFilter === "manual"
        ? "Manual Updates Only"
        : "GitHub + Manual Updates";

  const lines = [`### Work Summary: ${who} (${intent.dateRange.periodLabel})`, `*Source: ${sourceLabel}*`, ""];

  if (warnings.length > 0) {
    for (const w of warnings) {
      lines.push(`> ⚠️ ${w}`);
    }
    lines.push("");
  }

  if (deduped.projects.length === 0 || deduped.totalDedupedTasks === 0) {
    lines.push(`No matching ${intent.sourceFilter === "github" ? "commits" : intent.sourceFilter === "manual" ? "manual updates" : "commits or updates"} found for **${who}** during **${intent.dateRange.periodLabel}**.`);
    return lines.join("\n");
  }

  for (const proj of deduped.projects) {
    if (proj.tasks.length === 0) continue;
    lines.push(`**${proj.projectName}**`);
    proj.tasks.forEach((t, idx) => {
      const repeatBadge = t.count > 1 ? ` *(consolidated ${t.count} entries)*` : "";
      lines.push(`${idx + 1}. ${t.title}${repeatBadge}`);
    });
    lines.push("");
  }

  if (deduped.totalRawCommits > deduped.totalDedupedTasks) {
    lines.push(`*Summarized ${deduped.totalDedupedTasks} unique tasks (duplicates removed from ${deduped.totalRawCommits} commits).*`);
  }

  return lines.join("\n");
}

function buildGitHubContextForLLM(githubWork) {
  if (!githubWork) return "";
  const { intent, deduped, warnings } = githubWork;
  const who = intent.contributor ? `${intent.contributor.name} (${intent.contributor.github_username || intent.contributor.email || "no GitHub username mapped"})` : "All contributors";
  const projText = deduped.projects
    .map((p) => {
      const items = p.tasks.map((t, i) => `  ${i + 1}. ${t.title} [sources: ${t.sources.join("+")}, occurrences: ${t.count}]`).join("\n");
      return `- Project: ${p.projectName} (${p.commitCount} commits, ${p.manualCount} manual updates)\n${items || "  (no tasks)"}`;
    })
    .join("\n");

  return `\n\nDynamic Work Query Context (USE THIS DATA TO ANSWER):
- Target Contributor: ${who}
- Resolved Date Range: ${intent.dateRange.periodLabel} (${intent.dateRange.dateFrom.toLocaleString()} to ${intent.dateRange.dateTo.toLocaleString()})
- Requested Source Filter: ${intent.sourceFilter} (if "github", report ONLY GitHub commits; if "manual", report ONLY manual updates; if "both", combine and deduplicate both)
- Warnings: ${warnings.length > 0 ? warnings.join(" | ") : "None"}
- Pre-Deduplicated Work Items:
${projText || "None found for this period."}

INSTRUCTIONS FOR THIS QUERY:
- Summarize what the contributor worked on per project, removing any remaining semantic duplicates or repetitive WIP tasks.
- If no commits/updates were found, state that clearly without inventing tasks.
- If there are warnings (e.g. missing token or inaccessible repository), mention them clearly.`;
}

async function ingestChatUrlToKnowledgeBase(url) {
  const res = await fetch(`${getKbApiBase()}/api/kb/ingest-url`, {
    method: "POST",
    headers: getKbAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      url,
      owner_id: appState.session?.user?.id || null,
      access_token: appState.session?.access_token || null,
      save_to_db: true
    })
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.detail || `HTTP ${res.status}`);
  }
  const data = await res.json();
  loadKnowledgeDocuments();
  return {
    filename: data.document?.title || url,
    sourceType: data.document?.source_type || "web",
    summary: data.summary || "",
    extractedText: data.extracted_text || "",
    savedToDb: Boolean(data.saved_to_db),
    chunkCount: data.chunk_count || 0
  };
}

function shouldAutoIngestChatUrl(userQuery, url) {
  if (/^https?:\/\/(docs|drive)\.google\.com\//i.test(url)) return true;
  const stripped = userQuery.replace(url, "").trim();
  if (!stripped) return true;
  return /\b(save|store|train|learn|ingest|add|read|summarize|analyse|analyze|knowledge|kb|link|doc|document|page)\b/i.test(stripped);
}

async function processUserQuery(userQuery, attachedFile = null) {
  let effectiveQuery = userQuery;
  let effectiveAttachment = attachedFile;

  if (!effectiveAttachment) {
    const urlMatch = userQuery.match(/https?:\/\/[^\s<>"{}|\\^`\[\]]+/i);
    if (urlMatch && shouldAutoIngestChatUrl(userQuery, urlMatch[0])) {
      const targetUrl = urlMatch[0].replace(/[.,;!?)]+$/, "");
      try {
        effectiveAttachment = await ingestChatUrlToKnowledgeBase(targetUrl);
        showToast(`🌐 "${effectiveAttachment.filename}" saved to Knowledge Base!`);
        const remaining = userQuery.replace(urlMatch[0], "").trim();
        if (!remaining) {
          effectiveQuery = `I have added "${effectiveAttachment.filename}" to the Knowledge Base. Confirm it is stored and provide a concise summary of its key points.`;
        }
      } catch (err) {
        const errMsg = `⚠️ Could not read or store the link (${targetUrl}): ${err.message}`;
        return {
          isReport: false,
          text: formatMarkdownToHtml(errMsg),
          rawContent: errMsg
        };
      }
    }
  }

  const [githubWork, kbMatches] = await Promise.all([
    fetchGitHubWorkForQuery(effectiveQuery),
    fetchKnowledgeBaseContext(effectiveQuery)
  ]);
  let llmError = null;
  if (appState.aiProvider !== "local" && appState.apiKey) {
    try {
      const llmResult = await queryLLMAgent(effectiveQuery, githubWork, kbMatches, effectiveAttachment);
      if (llmResult) return llmResult;
    } catch (err) {
      llmError = err.message || "LLM request failed";
      console.info("[TeamPulse] LLM call unavailable, using smart engine:", err.message || err);
    }
  }

  return await answerWithSmartEngine(effectiveQuery, llmError, githubWork, kbMatches, effectiveAttachment);
}

function buildWorkspaceContext() {
  const empList = appState.employees.map((e, idx) => 
    `${idx + 1}. [ID: ${e.id}] ${e.name}${e.role ? ` (Role: ${e.role})` : ''}${e.email ? ` [Email: ${e.email}]` : ''}${e.phone ? ` [Phone: ${e.phone}]` : ''}`
  ).join("\n");

  const projList = appState.projects.map((p, idx) => {
    const memberNames = appState.projectMembers
      .filter(pm => String(pm.project_id) === String(p.id))
      .map(pm => appState.employees.find(e => String(e.id) === String(pm.employee_id))?.name)
      .filter(Boolean);
    return `${idx + 1}. [ID: ${p.id}] ${p.name}${p.key ? ` [Key: ${p.key}]` : ''} - Status: ${p.status || 'Active'}${p.github_repo ? ` [Repo: ${p.github_repo}]` : ''}${memberNames.length ? ` [Members: ${memberNames.join(", ")}]` : ''}${p.start_date ? ` (Start: ${p.start_date})` : ''}${p.deadline ? ` (Deadline: ${p.deadline})` : ''}`;
  }).join("\n");

  const taskList = appState.tasks.map((t, idx) => {
    const proj = appState.projects.find(p => p.id === t.project_id);
    return `${idx + 1}. [ID: ${t.id}] "${t.title}" (Project: ${proj ? proj.name : 'Unknown'}, Status: ${t.status || 'to-do'}, Priority: ${t.priority || 'Medium'}${t.assignee ? `, Assignee: ${t.assignee}` : ''})`;
  }).join("\n");

  const subtaskList = appState.subtasks.map((s, idx) => {
    const parentTask = appState.tasks.find(t => t.id === s.task_id);
    return `${idx + 1}. [ID: ${s.id}] "${s.title}" (Task: ${parentTask ? parentTask.title : `#${s.task_id}`}, Status: ${s.status || 'to-do'}, Priority: ${s.priority || 'Medium'})`;
  }).join("\n");

  const updatesList = appState.updates.length > 0
    ? appState.updates.map((u, idx) => 
        `${idx + 1}. [${u.timestamp || u.date}] ${u.member} (${u.project}): Status: ${u.status} | Tasks: ${u.tasks}${u.blockers ? ` | BLOCKER: ${u.blockers}` : ''}`
      ).join("\n")
    : "No hourly updates logged yet.";

  return `Current Workspace Context:
- Current Time: ${new Date().toLocaleString()}
- Authenticated User: ${appState.session?.user?.email || 'Not signed in (read-only until signed in via Manage tab)'}
- Team Members / Employees (${appState.employees.length} total):
${empList || 'None found.'}

- Projects (${appState.projects.length} total):
${projList || 'None found.'}

- Tasks (${appState.tasks.length} total):
${taskList || 'None found.'}

- Subtasks (${appState.subtasks.length} total):
${subtaskList || 'None found.'}

- Hourly Team Updates (${appState.updates.length} total):
${updatesList}`;
}

// Query LLM (Passes Full Conversation History + CRUD Action Protocol + Knowledge Base)
async function queryLLMAgent(userQuery, githubWork = null, kbMatches = [], attachedFile = null) {
  const context =
    buildWorkspaceContext() +
    buildGitHubContextForLLM(githubWork) +
    buildKnowledgeBaseContextForLLM(kbMatches, attachedFile);
  const systemPrompt = `You are TeamPulse AI, an intelligent project manager and team assistant.
You have complete knowledge of the user's workspace, including team members/employees, projects, tasks, subtasks, hourly team updates, GitHub activity, AND the Knowledge Base (uploaded PDFs, Excel sheets, text notes, and scraped web pages).
You have conversation memory: you MUST read and understand the previous messages in the conversation to resolve pronouns, references, and follow-up questions.

CRUD CAPABILITIES:
You can CREATE, UPDATE, and DELETE employees, projects, tasks, and subtasks in Supabase!
- When the user asks to create/update/delete an item, check if you have the required fields:
  - create_employee requires: name (optional: role, email, phone, github_username)
  - create_project requires: name (optional: key, status, description, github_repo, github_branch)
  - create_task requires: title, project_id or project_name (optional: status, priority, assignee, type)
  - create_subtask requires: title, task_id or task_title (optional: status, priority)
  - assign_project_member requires: project_id or project_name, employee_id or employee_name (assigns a team member directly to a project)
  - remove_project_member requires: project_id or project_name, employee_id or employee_name
  - update_* / delete_* requires: id or name/title of the existing record.
  - IMPORTANT: Whenever the user provides a GitHub repository URL or \`owner/repo\` for a project, ALWAYS put it in \`github_repo\` (and branch in \`github_branch\`), NEVER in \`description\`. Whenever the user provides a GitHub username for an employee, put it in \`github_username\`.
  - IMPORTANT: You CAN assign team members directly to a project using \`assign_project_member\` (do NOT say assignment only happens at the task level).
- If required fields are MISSING (for example, the user says "can u create the employee" without giving a name), DO NOT list employees and DO NOT output a json-action block. Instead, ask the user clearly for the missing details (e.g., Name, and optionally Role, Email, Phone).
- When you DO have the required details, output a \`\`\`json-action\`\`\` block with either a single action object OR a JSON array of multiple actions (use an array whenever the user asks to create, update, or delete multiple records at once, e.g. "delete all projects" or "remove A and B"):
  \`\`\`json-action
  [
    {"action":"create_employee","data":{"name":"John Doe","role":"Developer","email":"john@example.com"}}
  ]
  \`\`\`
  Supported actions: create_employee, update_employee, delete_employee, create_project, update_project, delete_project, assign_project_member, remove_project_member, create_task, update_task, delete_task, create_subtask, update_subtask, delete_subtask.
  For update_* include "id" (or "name"/"title") and "data": { ...fields }.
  For delete_* include "id" (or "name"/"title").

Guidelines:
1. Answer ANY question clearly, conversationally, and accurately based on the Workspace Context.
2. Never list all employees when the user is asking to create, update, or delete an employee.
3. Only output a \`\`\`json-action\`\`\` block when the user is explicitly asking to create, update, or delete a record. Never output \`\`\`json-action\`\`\` for read, list, search, or status questions.
4. REPORT & MANAGER SUMMARY FORMAT: When asked for team updates, progress, daily/weekly summaries, or a manager report:
   - Organize the response **person-wise**, then **project-wise** under each person, with **numbered** concise summaries of their work:
     *yash*:
     reports:
     1. Worked on the reports UI and functionality.
     sunya mart:
     1. Implemented a sticky breadcrumb navigation bar on the Product Detail page.
   - If multiple members worked on the same project, list the project under each member's section.
   - Summarize tasks concisely in clear, manager-friendly language. Do NOT dump raw \`[Drag & Drop]\` / \`[AI Agent]\` prefixes, \`status -> status\` log strings, or wide Markdown tables.
5. Keep answers direct, friendly, and structured.

${context}`;

  const recentHistory = appState.chatHistory.slice(-12).map(m => ({
    role: m.role,
    content: m.rawContent || m.content
  }));

  const messagesPayload = [
    { role: "system", content: systemPrompt },
    ...recentHistory
  ];

  let reply = null;

  if (appState.aiProvider === "openrouter") {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${appState.apiKey}`
      },
      body: JSON.stringify({
        model: appState.aiModel || "openrouter/auto",
        messages: messagesPayload
      })
    });
    if (!response.ok) throw new Error(`OpenRouter HTTP ${response.status}`);
    const data = await response.json();
    reply = data?.choices?.[0]?.message?.content;
  } else if (appState.aiProvider === "openai") {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${appState.apiKey}`
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: messagesPayload
      })
    });
    if (!response.ok) throw new Error(`OpenAI HTTP ${response.status}`);
    const data = await response.json();
    reply = data?.choices?.[0]?.message?.content;
  } else if (appState.aiProvider === "gemini") {
    const geminiContents = recentHistory.map(m => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }]
    }));
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(appState.apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: geminiContents
      })
    });
    if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
    const data = await response.json();
    reply = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  }

  if (!reply) return null;

  // Check for one or more json-action blocks (single object or array of actions)
  const actionMatches = [...reply.matchAll(/```json-action\s*([\s\S]*?)```/gi)];
  if (actionMatches.length > 0) {
    try {
      const actions = [];
      for (const m of actionMatches) {
        const parsed = JSON.parse(m[1].trim());
        if (Array.isArray(parsed)) actions.push(...parsed);
        else if (parsed && typeof parsed === "object") actions.push(parsed);
      }
      const results = [];
      for (const actionObj of actions) {
        results.push(await executeCrudAction(actionObj));
      }
      const cleanReply = reply.replace(/```json-action[\s\S]*?```/gi, "").trim();
      const resultMsg = results.join("\n");
      const combined = cleanReply ? `${cleanReply}\n\n${resultMsg}` : resultMsg;
      return { isReport: false, text: formatMarkdownToHtml(combined), rawContent: combined };
    } catch (err) {
      return { isReport: false, text: formatCrudErrorHtml(err) };
    }
  }

  const isReport = /report|weekly|summary|blockers/i.test(userQuery);
  if (isReport) {
    return formatLlmReportResponse(userQuery, reply);
  }
  return { isReport: false, text: formatMarkdownToHtml(reply), rawContent: reply };
}

function formatLlmReportResponse(userQuery, llmText) {
  const { filteredUpdates, targetProject, periodLabel, metrics } = filterUpdatesForQuery(userQuery);
  return {
    isReport: true,
    title: userQuery.toLowerCase().includes("weekly") ? `Weekly Report: ${targetProject}` : `Team Update Report: ${targetProject}`,
    scope: targetProject,
    period: periodLabel,
    metrics,
    filteredUpdates,
    htmlBody: `<div style="line-height:1.5; font-size:12px;">${formatMarkdownToHtml(llmText)}</div>`,
    markdownBody: llmText
  };
}

// -------------------------------------------------------------
// 6B. SUPABASE CRUD EXECUTOR (Employees, Projects, Tasks, Subtasks)
// -------------------------------------------------------------
async function supabaseRequest(table, method, query = "", body = null) {
  await ensureValidSession();
  const headers = getSupabaseHeaders({
    "Content-Type": "application/json",
    "Prefer": "return=representation"
  });
  const url = `${SUPABASE_CONFIG.url}/rest/v1/${table}${query}`;
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }

  if (!res.ok) {
    const msg = data?.message || data?.hint || data?.error_description || text || `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403 || /row-level security/i.test(msg)) {
      throw new Error("Permission denied by Supabase RLS. Please sign in to your account in the Manage tab first.");
    }
    throw new Error(msg);
  }
  return Array.isArray(data) ? data[0] : data;
}

function requireOwnerId() {
  const ownerId = appState.session?.user?.id;
  if (!ownerId) {
    throw new Error("AUTH_REQUIRED");
  }
  return ownerId;
}

function formatCrudErrorHtml(err) {
  if (err?.message === "AUTH_REQUIRED" || /sign in to your supabase account/i.test(err?.message || "")) {
    return `<p>⚠️ Please sign in to your Supabase account in the <strong>Manage</strong> tab to create, update, or delete records.</p>
            <button type="button" class="btn-secondary btn-sm js-open-manage" style="margin-top:6px;">🔐 Open Manage Tab &amp; Sign In</button>`;
  }
  return `<p>⚠️ ${escapeHtml(err?.message || "Action failed.")}</p>`;
}

function findEntityRecord(list, idOrName, nameFields = ["name", "title", "key"]) {
  if (idOrName === undefined || idOrName === null || idOrName === "") return null;
  const numericId = Number(idOrName);
  if (!isNaN(numericId) && String(idOrName).trim() !== "") {
    const byId = list.find(item => Number(item.id) === numericId);
    if (byId) return byId;
  }
  const needle = String(idOrName).trim().toLowerCase();
  return list.find(item => nameFields.some(f => item[f] && String(item[f]).toLowerCase() === needle))
    || list.find(item => nameFields.some(f => item[f] && String(item[f]).toLowerCase().includes(needle)))
    || null;
}

async function executeCrudAction(actionObj) {
  const { action, data = {} } = actionObj || {};
  const ownerId = requireOwnerId();

  if (action === "create_employee") {
    if (!data.name) throw new Error("Employee name is required.");
    const payload = {
      name: data.name,
      role: data.role || null,
      email: data.email || null,
      phone: data.phone || null,
      owner_id: ownerId
    };
    if (data.github_username) payload.github_username = String(data.github_username).trim();
    let created;
    try {
      created = await supabaseRequest("employees", "POST", "", payload);
    } catch (err) {
      if (/github_username/i.test(err.message || "")) {
        delete payload.github_username;
        created = await supabaseRequest("employees", "POST", "", payload);
      } else {
        throw err;
      }
    }
    if (data.github_username && created?.id) {
      appState.githubEmployeeOverrides[String(created.id)] = { github_username: String(data.github_username).trim() };
      chrome.storage.local.set({ githubEmployeeOverrides: appState.githubEmployeeOverrides });
    }
    await syncSupabaseData();
    return `✅ Created employee **${created?.name || data.name}**${created?.id ? ` (ID: ${created.id})` : ""}.`;
  }

  if (action === "update_employee") {
    const target = findEntityRecord(appState.employees, actionObj.id || actionObj.name || data.id || data.name, ["name", "email"]);
    if (!target) throw new Error("Employee not found.");
    const patch = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.role !== undefined) patch.role = data.role;
    if (data.email !== undefined) patch.email = data.email;
    if (data.phone !== undefined) patch.phone = data.phone;
    if (data.github_username !== undefined) patch.github_username = data.github_username ? String(data.github_username).trim() : null;

    let updated = null;
    if (Object.keys(patch).length > 0) {
      try {
        updated = await supabaseRequest("employees", "PATCH", `?id=eq.${target.id}`, patch);
      } catch (err) {
        if (/github_username/i.test(err.message || "")) {
          const cleanPatch = { ...patch };
          delete cleanPatch.github_username;
          if (Object.keys(cleanPatch).length > 0) {
            updated = await supabaseRequest("employees", "PATCH", `?id=eq.${target.id}`, cleanPatch);
          }
        } else {
          throw err;
        }
      }
    }
    if (data.github_username !== undefined) {
      appState.githubEmployeeOverrides[String(target.id)] = { github_username: data.github_username ? String(data.github_username).trim() : "" };
      chrome.storage.local.set({ githubEmployeeOverrides: appState.githubEmployeeOverrides });
    }
    await syncSupabaseData();
    return `✅ Updated employee **${updated?.name || target.name}** (ID: ${target.id}).`;
  }

  if (action === "delete_employee") {
    const target = findEntityRecord(appState.employees, actionObj.id || actionObj.name || data.id || data.name, ["name", "email"]);
    if (!target) throw new Error("Employee not found.");
    await supabaseRequest("employees", "DELETE", `?id=eq.${target.id}`);
    await syncSupabaseData();
    return `🗑️ Deleted employee **${target.name}** (ID: ${target.id}).`;
  }

  if (action === "create_project") {
    if (!data.name) throw new Error("Project name is required.");
    const autoKey = (data.key || data.name).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 14) || `PRJ-${Date.now()}`;
    const normRepo = data.github_repo && window.TeamPulseGitHub
      ? window.TeamPulseGitHub.normalizeGitHubRepo(data.github_repo)
      : (data.github_repo || "");
    const payload = {
      name: data.name,
      key: autoKey,
      status: data.status || "Planning",
      description: data.description || null,
      start_date: data.start_date || null,
      deadline: data.deadline || null,
      owner_id: ownerId
    };
    if (normRepo) payload.github_repo = normRepo;
    if (data.github_branch) payload.github_branch = String(data.github_branch).trim();

    let created;
    try {
      created = await supabaseRequest("projects", "POST", "", payload);
    } catch (err) {
      if (/github_/i.test(err.message || "")) {
        delete payload.github_repo;
        delete payload.github_branch;
        created = await supabaseRequest("projects", "POST", "", payload);
      } else {
        throw err;
      }
    }
    if ((normRepo || data.github_branch) && created?.id) {
      appState.githubProjectOverrides[String(created.id)] = {
        github_repo: normRepo || "",
        github_branch: data.github_branch ? String(data.github_branch).trim() : ""
      };
      chrome.storage.local.set({ githubProjectOverrides: appState.githubProjectOverrides });
    }
    await syncSupabaseData();
    return `✅ Created project **${created?.name || data.name}** [${created?.key || autoKey}]${normRepo ? ` (Repo: ${normRepo})` : ""}.`;
  }

  if (action === "update_project") {
    const target = findEntityRecord(appState.projects, actionObj.id || actionObj.name || data.id || data.name, ["name", "key"]);
    if (!target) throw new Error("Project not found.");
    const patch = {};
    ["name", "key", "status", "description", "start_date", "deadline", "github_branch"].forEach(k => {
      if (data[k] !== undefined) patch[k] = data[k];
    });
    if (data.github_repo !== undefined) {
      const normRepo = data.github_repo && window.TeamPulseGitHub
        ? window.TeamPulseGitHub.normalizeGitHubRepo(data.github_repo)
        : (data.github_repo || "");
      patch.github_repo = normRepo || null;
    }

    let updated = null;
    if (Object.keys(patch).length > 0) {
      try {
        updated = await supabaseRequest("projects", "PATCH", `?id=eq.${target.id}`, patch);
      } catch (err) {
        if (/github_/i.test(err.message || "")) {
          const cleanPatch = { ...patch };
          delete cleanPatch.github_repo;
          delete cleanPatch.github_branch;
          if (Object.keys(cleanPatch).length > 0) {
            updated = await supabaseRequest("projects", "PATCH", `?id=eq.${target.id}`, cleanPatch);
          }
        } else {
          throw err;
        }
      }
    }
    if (data.github_repo !== undefined || data.github_branch !== undefined) {
      const prev = appState.githubProjectOverrides[String(target.id)] || {};
      appState.githubProjectOverrides[String(target.id)] = {
        github_repo: patch.github_repo !== undefined ? (patch.github_repo || "") : (prev.github_repo || target.github_repo || ""),
        github_branch: patch.github_branch !== undefined ? (patch.github_branch || "") : (prev.github_branch || target.github_branch || "")
      };
      chrome.storage.local.set({ githubProjectOverrides: appState.githubProjectOverrides });
    }
    await syncSupabaseData();
    return `✅ Updated project **${updated?.name || target.name}** (ID: ${target.id})${patch.github_repo ? ` (Repo: ${patch.github_repo})` : ""}.`;
  }

  if (action === "delete_project") {
    const target = findEntityRecord(appState.projects, actionObj.id || actionObj.name || data.id || data.name, ["name", "key"]);
    if (!target) throw new Error("Project not found.");
    await supabaseRequest("projects", "DELETE", `?id=eq.${target.id}`);
    await syncSupabaseData();
    return `🗑️ Deleted project **${target.name}** (ID: ${target.id}).`;
  }

  if (action === "assign_project_member" || action === "remove_project_member") {
    const proj = findEntityRecord(appState.projects, actionObj.project_id || data.project_id || actionObj.project_name || data.project_name, ["name", "key"]);
    if (!proj) throw new Error("Project not found.");
    const emp = findEntityRecord(appState.employees, actionObj.employee_id || data.employee_id || actionObj.employee_name || data.employee_name || actionObj.name || data.name, ["name", "email"]);
    if (!emp) throw new Error("Employee not found.");

    if (action === "assign_project_member") {
      const exists = appState.projectMembers.some(
        pm => String(pm.project_id) === String(proj.id) && String(pm.employee_id) === String(emp.id)
      );
      if (exists) return `ℹ️ **${emp.name}** is already assigned to **${proj.name}**.`;
      try {
        await supabaseRequest("project_members", "POST", "", {
          project_id: proj.id,
          employee_id: emp.id,
          name: emp.name,
          owner_id: ownerId
        });
      } catch (err) {
        if (/owner_id/i.test(err.message || "")) {
          await supabaseRequest("project_members", "POST", "", {
            project_id: proj.id,
            employee_id: emp.id,
            name: emp.name
          });
        } else {
          throw err;
        }
      }
      await syncSupabaseData();
      return `✅ Assigned **${emp.name}** to project **${proj.name}**.`;
    } else {
      await supabaseRequest("project_members", "DELETE", `?project_id=eq.${proj.id}&employee_id=eq.${emp.id}`);
      await syncSupabaseData();
      return `🗑️ Removed **${emp.name}** from project **${proj.name}**.`;
    }
  }

  if (action === "create_task") {
    if (!data.title) throw new Error("Task title is required.");
    let projId = data.project_id ? Number(data.project_id) : null;
    if (!projId && data.project_name) {
      const proj = findEntityRecord(appState.projects, data.project_name, ["name", "key"]);
      if (proj) projId = proj.id;
    }
    if (!projId && appState.projects.length > 0) {
      projId = appState.projects[0].id;
    }
    const created = await supabaseRequest("tasks", "POST", "", {
      title: data.title,
      project_id: projId || null,
      status: data.status || "to-do",
      priority: data.priority || "Medium",
      type: data.type || "Task",
      assignee: data.assignee || null,
      owner_id: ownerId
    });
    await syncSupabaseData();
    return `✅ Created task **${created?.title || data.title}**${created?.id ? ` (ID: ${created.id})` : ""}.`;
  }

  if (action === "update_task") {
    const target = findEntityRecord(appState.tasks, actionObj.id || actionObj.title || data.id || data.title, ["title"]);
    if (!target) throw new Error("Task not found.");
    const patch = {};
    ["title", "status", "priority", "type", "assignee"].forEach(k => {
      if (data[k] !== undefined) patch[k] = data[k];
    });
    if (data.project_id !== undefined) patch.project_id = Number(data.project_id) || null;
    const updated = await supabaseRequest("tasks", "PATCH", `?id=eq.${target.id}`, patch);
    await syncSupabaseData();
    return `✅ Updated task **${updated?.title || target.title}** (ID: ${target.id}).`;
  }

  if (action === "delete_task") {
    const target = findEntityRecord(appState.tasks, actionObj.id || actionObj.title || data.id || data.title, ["title"]);
    if (!target) throw new Error("Task not found.");
    await supabaseRequest("tasks", "DELETE", `?id=eq.${target.id}`);
    await syncSupabaseData();
    return `🗑️ Deleted task **${target.title}** (ID: ${target.id}).`;
  }

  if (action === "create_subtask") {
    if (!data.title) throw new Error("Subtask title is required.");
    let taskId = data.task_id ? Number(data.task_id) : null;
    if (!taskId && data.task_title) {
      const parent = findEntityRecord(appState.tasks, data.task_title, ["title"]);
      if (parent) taskId = parent.id;
    }
    if (!taskId && appState.tasks.length > 0) {
      taskId = appState.tasks[0].id;
    }
    const created = await supabaseRequest("subtasks", "POST", "", {
      title: data.title,
      task_id: taskId || null,
      status: data.status || "to-do",
      priority: data.priority || "Medium",
      owner_id: ownerId
    });
    await syncSupabaseData();
    return `✅ Created subtask **${created?.title || data.title}**${created?.id ? ` (ID: ${created.id})` : ""}.`;
  }

  if (action === "update_subtask") {
    const target = findEntityRecord(appState.subtasks, actionObj.id || actionObj.title || data.id || data.title, ["title"]);
    if (!target) throw new Error("Subtask not found.");
    const patch = {};
    ["title", "status", "priority"].forEach(k => {
      if (data[k] !== undefined) patch[k] = data[k];
    });
    if (data.task_id !== undefined) patch.task_id = Number(data.task_id) || null;
    const updated = await supabaseRequest("subtasks", "PATCH", `?id=eq.${target.id}`, patch);
    await syncSupabaseData();
    return `✅ Updated subtask **${updated?.title || target.title}** (ID: ${target.id}).`;
  }

  if (action === "delete_subtask") {
    const target = findEntityRecord(appState.subtasks, actionObj.id || actionObj.title || data.id || data.title, ["title"]);
    if (!target) throw new Error("Subtask not found.");
    await supabaseRequest("subtasks", "DELETE", `?id=eq.${target.id}`);
    await syncSupabaseData();
    return `🗑️ Deleted subtask **${target.title}** (ID: ${target.id}).`;
  }

  throw new Error(`Unsupported action: ${action}`);
}

// -------------------------------------------------------------
// 7. SMART HEURISTIC FALLBACK WITH CONVERSATION MEMORY & CRUD
// -------------------------------------------------------------
function levenshteinDistance(a, b) {
  const s = String(a || "").toLowerCase();
  const t = String(b || "").toLowerCase();
  const dp = Array.from({ length: s.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      dp[i][j] = s[i - 1] === t[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[s.length][t.length];
}

function findRecordWithFuzzy(list, ref, fields) {
  const exact = findEntityRecord(list, ref, fields);
  if (exact) return exact;
  const needle = String(ref || "").trim().toLowerCase();
  if (needle.length < 4) return null;
  let best = null;
  let bestDist = 3;
  for (const item of list) {
    for (const f of fields) {
      const val = item[f] ? String(item[f]).trim().toLowerCase() : "";
      if (!val) continue;
      const d = levenshteinDistance(needle, val);
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }
  }
  return best;
}

function resolveDeleteTargets(refText, preferredEntity = null) {
  const entityConfigs = [
    { type: "employee", list: appState.employees, idFields: ["name", "email"], filterFields: ["role", "name"] },
    { type: "project", list: appState.projects, idFields: ["name", "key"], filterFields: ["status", "name"] },
    { type: "task", list: appState.tasks, idFields: ["title"], filterFields: ["status", "priority", "assignee", "title"] },
    { type: "subtask", list: appState.subtasks, idFields: ["title"], filterFields: ["status", "priority", "title"] }
  ];
  const configs = preferredEntity ? entityConfigs.filter(c => c.type === preferredEntity) : entityConfigs;

  const allMatch = refText.match(/^all\s+(?:the\s+)?(.+)$/i);
  if (allMatch) {
    const rawFilter = allMatch[1].trim().toLowerCase();
    const isWholeEntity =
      /^(employees?|members?|staff|users?|projects?|tasks?|sub[\s-]?tasks?)$/i.test(rawFilter);
    const singularFilter = rawFilter.replace(/s$/i, "");
    const targets = [];
    for (const cfg of configs) {
      const hits = isWholeEntity
        ? cfg.list
        : cfg.list.filter(item =>
            cfg.filterFields.some(f => {
              const val = item[f] ? String(item[f]).toLowerCase() : "";
              return val && (val.includes(rawFilter) || (singularFilter.length >= 3 && val.includes(singularFilter)));
            })
          );
      if (hits.length > 0) {
        hits.forEach(record => targets.push({ entity: cfg.type, record }));
        break;
      }
    }
    return { targets, unmatched: targets.length === 0 ? [refText] : [] };
  }

  const parts = refText.split(/\s*(?:,|&|\band\b)\s*/i).map(s => s.replace(/^(?:the|a|an)\s+/i, "").trim()).filter(Boolean);
  const targets = [];
  const unmatched = [];
  const seen = new Set();

  for (const part of parts) {
    let matched = null;
    for (const cfg of configs) {
      const rec = findRecordWithFuzzy(cfg.list, part, cfg.idFields);
      if (rec) {
        matched = { entity: cfg.type, record: rec };
        break;
      }
    }
    if (matched) {
      const key = `${matched.entity}:${matched.record.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        targets.push(matched);
      }
    } else {
      unmatched.push(part);
    }
  }
  return { targets, unmatched };
}

async function handleSmartCrudIntent(query) {
  const q = query.trim();
  const ql = q.toLowerCase();

  // Never treat questions or read/list/status requests as CRUD mutations
  const isReadOrQuestion =
    /^(what|who|where|when|why|how|which|whose|is|are|was|were|do|does|did|show|list|tell|give|find|get|check|search|display|summarize|any)\b/i.test(ql) ||
    /^(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:tell|show|list|find|check|get|explain|summarize|give)\b/i.test(ql);
  if (isReadOrQuestion) return null;

  const isCreate =
    /\b(create|add|insert|register|make)\b/i.test(ql) ||
    /^(?:new)\s+(?:employee|member|project|task|sub[\s-]?task)\b/i.test(ql);
  const isUpdate =
    (/\b(update|edit|modify|rename|change|capitalize|uppercase|lowercase)\b/i.test(ql) ||
      /\bfirst\s+letter\s+upper\s*case\b/i.test(ql)) &&
    !/\b(hourly|team|status|latest|any)\s+update\b/i.test(ql);
  const isDelete = /\b(delete|remove|drop)\b/i.test(ql);
  if (!isCreate && !isUpdate && !isDelete) return null;

  let entity = null;
  if (/\bsub[\s-]?tasks?\b/i.test(ql)) entity = "subtask";
  else if (/\btasks?\b/i.test(ql)) entity = "task";
  else if (/\bprojects?\b/i.test(ql)) entity = "project";
  else if (/\b(employees?|members?|staff|users?)\b/i.test(ql)) entity = "employee";

  const findMentionedEntity = () => {
    const candidates = [
      { type: "employee", list: appState.employees, fields: ["name", "email"] },
      { type: "project", list: appState.projects, fields: ["name", "key"] },
      { type: "task", list: appState.tasks, fields: ["title"] },
      { type: "subtask", list: appState.subtasks, fields: ["title"] }
    ];
    let best = null;
    for (const c of candidates) {
      for (const item of c.list) {
        for (const f of c.fields) {
          const val = item[f] ? String(item[f]).trim() : "";
          if (val.length >= 2 && ql.includes(val.toLowerCase())) {
            if (!best || val.length > best.len) {
              best = { type: c.type, record: item, len: val.length };
            }
          }
        }
      }
    }
    return best;
  };

  let deleteRef = "";
  let deleteResolution = { targets: [], unmatched: [] };
  if (isDelete) {
    const allEntityMatch = q.match(/(?:delete|remove|drop)\s+(all\s+(?:the\s+)?(?:employees?|members?|staff|users?|projects?|tasks?|sub[\s-]?tasks?))\s*$/i);
    const explicitMatch = q.match(/(?:delete|remove|drop)\s+(?:all\s+)?(?:the\s+)?(?:employees?|members?|projects?|tasks?|sub[\s-]?tasks?)\s+#?([^;\n]+)/i);
    const genericMatch = q.match(/(?:delete|remove|drop)\s+(?:the\s+|a\s+|an\s+)?#?([^;\n]+)/i);
    deleteRef = (allEntityMatch ? allEntityMatch[1] : explicitMatch ? explicitMatch[1] : genericMatch ? genericMatch[1] : "").trim();

    if (deleteRef) {
      deleteResolution = resolveDeleteTargets(deleteRef, entity);
      if (!entity && deleteResolution.targets.length > 0) {
        entity = deleteResolution.targets[0].entity;
      }
      if (deleteResolution.targets.length === 0) {
        return {
          isReport: false,
          text: `<p>🗑️ Could not find any matching ${entity || "employee, project, task, or subtask"} for <strong>${escapeHtml(deleteRef)}</strong>.</p>`
        };
      }
    }
  }

  let mentionedForUpdate = null;
  if (isUpdate && !entity) {
    mentionedForUpdate = findMentionedEntity();
    if (mentionedForUpdate) entity = mentionedForUpdate.type;
  }

  if (!entity) return null;

  // Helper to extract key:value pairs like "role Developer", "email a@b.com"
  const extractField = (label) => {
    const rx = new RegExp(`(?:${label})\\s*(?:is|=|:|\\s)\\s*([^,;\\n]+)`, "i");
    const m = q.match(rx);
    return m ? m[1].trim() : null;
  };

  if (isCreate) {
    if (entity === "employee") {
      // Check if user actually gave a name (not just "can u create the employee")
      const nameMatch = q.match(/(?:create|add|new|register)\s+(?:an?\s+|the\s+)?(?:employee|member)\s+(?:named\s+|called\s+)?([a-zA-Z][a-zA-Z0-9 ._-]*)/i);
      let name = nameMatch ? nameMatch[1].split(/[,;]|(?:\s+(?:role|email|phone|as)\b)/i)[0].trim() : "";
      if (!name || /^(please|now|for me|here)$/i.test(name)) {
        return {
          isReport: false,
          text: `<p>👤 To create an employee, please provide their details — for example:</p>
                 <p style="margin-top:4px;"><code>create employee Rahul, role Developer, email rahul@example.com</code></p>
                 <p style="margin-top:4px; font-size:11px; color:var(--text-muted);">Or open the <strong>Manage → Employees</strong> tab to add, edit, or delete employees directly.</p>`
        };
      }
      try {
        const res = await executeCrudAction({
          action: "create_employee",
          data: { name, role: extractField("role"), email: extractField("email"), phone: extractField("phone") }
        });
        return { isReport: false, text: formatMarkdownToHtml(res), rawContent: res };
      } catch (err) {
        return { isReport: false, text: formatCrudErrorHtml(err) };
      }
    }

    if (entity === "project") {
      const nameMatch = q.match(/(?:create|add|new)\s+(?:a\s+|the\s+)?project\s+(?:named\s+|called\s+)?([^,;\n]+)/i);
      const name = nameMatch ? nameMatch[1].trim() : "";
      if (!name) {
        return {
          isReport: false,
          text: `<p>📁 To create a project, please provide a name — for example: <code>create project Mobile CRM</code>, or use the <strong>Manage → Projects</strong> tab.</p>`
        };
      }
      try {
        const res = await executeCrudAction({
          action: "create_project",
          data: { name, status: extractField("status") || "Planning", description: extractField("description") }
        });
        return { isReport: false, text: formatMarkdownToHtml(res), rawContent: res };
      } catch (err) {
        return { isReport: false, text: formatCrudErrorHtml(err) };
      }
    }

    if (entity === "task") {
      const titleMatch = q.match(/(?:create|add|new)\s+(?:a\s+|the\s+)?task\s+(?:named\s+|called\s+)?([^,;\n]+)/i);
      const title = titleMatch ? titleMatch[1].split(/\s+(?:in|for)\s+project\b/i)[0].trim() : "";
      if (!title) {
        return {
          isReport: false,
          text: `<p>✅ To create a task, please provide a title — for example: <code>create task Setup OAuth in project Atloom</code>, or use the <strong>Manage → Tasks</strong> tab.</p>`
        };
      }
      const projMatch = q.match(/(?:in|for)\s+project\s+([^,;\n]+)/i);
      try {
        const res = await executeCrudAction({
          action: "create_task",
          data: { title, project_name: projMatch ? projMatch[1].trim() : null, assignee: extractField("assignee") }
        });
        return { isReport: false, text: formatMarkdownToHtml(res), rawContent: res };
      } catch (err) {
        return { isReport: false, text: formatCrudErrorHtml(err) };
      }
    }

    if (entity === "subtask") {
      const titleMatch = q.match(/(?:create|add|new)\s+(?:a\s+|the\s+)?sub[\s-]?task\s+(?:named\s+|called\s+)?([^,;\n]+)/i);
      const title = titleMatch ? titleMatch[1].split(/\s+(?:in|for)\s+task\b/i)[0].trim() : "";
      if (!title) {
        return {
          isReport: false,
          text: `<p>🔹 To create a subtask, please provide a title — for example: <code>create subtask Build API for task 62</code>, or use the <strong>Manage → Subtasks</strong> tab.</p>`
        };
      }
      const taskMatch = q.match(/(?:in|for)\s+task\s+([^,;\n]+)/i);
      try {
        const res = await executeCrudAction({
          action: "create_subtask",
          data: { title, task_title: taskMatch ? taskMatch[1].trim() : null }
        });
        return { isReport: false, text: formatMarkdownToHtml(res), rawContent: res };
      } catch (err) {
        return { isReport: false, text: formatCrudErrorHtml(err) };
      }
    }
  }

  if (isDelete) {
    if (!deleteRef) {
      return {
        isReport: false,
        text: `<p>🗑️ Please specify which ${entity} to delete (by ID, name, or filter like <code>remove all app developers</code>), or use the <strong>Manage</strong> tab.</p>`
      };
    }
    try {
      const messages = [];
      for (const t of deleteResolution.targets) {
        const res = await executeCrudAction({ action: `delete_${t.entity}`, id: t.record.id });
        messages.push(res);
      }
      if (deleteResolution.unmatched.length > 0) {
        messages.push(`⚠️ Not found: ${deleteResolution.unmatched.join(", ")}`);
      }
      const combined = messages.join("\n");
      return { isReport: false, text: formatMarkdownToHtml(combined), rawContent: combined };
    } catch (err) {
      return { isReport: false, text: formatCrudErrorHtml(err) };
    }
  }

  if (isUpdate) {
    const entityMap = {
      employee: { list: appState.employees, fields: ["name", "email"], labelField: "name", allowed: ["name", "role", "email", "phone"] },
      project: { list: appState.projects, fields: ["name", "key"], labelField: "name", allowed: ["name", "key", "status", "description", "start_date", "deadline"] },
      task: { list: appState.tasks, fields: ["title"], labelField: "title", allowed: ["title", "status", "priority", "assignee", "type", "description"] },
      subtask: { list: appState.subtasks, fields: ["title"], labelField: "title", allowed: ["title", "status", "priority", "description"] }
    };
    const cfg = entityMap[entity];
    let target = mentionedForUpdate?.type === entity ? mentionedForUpdate.record : null;

    if (!target) {
      const idMatch = q.match(/#(\d+)/);
      if (idMatch) target = findEntityRecord(cfg.list, idMatch[1], cfg.fields);
    }
    if (!target) {
      let bestLen = 0;
      for (const item of cfg.list) {
        for (const f of cfg.fields) {
          const val = item[f] ? String(item[f]).trim() : "";
          if (val.length >= 2 && ql.includes(val.toLowerCase()) && val.length > bestLen) {
            target = item;
            bestLen = val.length;
          }
        }
      }
    }

    if (!target) {
      return {
        isReport: false,
        text: `<p>✏️ Please specify which ${entity} to update (by name or ID), or use the <strong>Manage → ${entity.charAt(0).toUpperCase() + entity.slice(1)}s</strong> tab.</p>`
      };
    }

    const patch = {};
    const currentLabel = String(target[cfg.labelField] || "");

    if (/\bfirst\s+letter\s+upper\s*case\b|\bcapitalize\b|\btitle\s*case\b/i.test(ql)) {
      if (currentLabel) patch[cfg.labelField] = currentLabel.replace(/\b\w/g, c => c.toUpperCase());
    } else if (/\bupper\s*case\b/i.test(ql)) {
      if (currentLabel) patch[cfg.labelField] = currentLabel.toUpperCase();
    } else if (/\blower\s*case\b/i.test(ql)) {
      if (currentLabel) patch[cfg.labelField] = currentLabel.toLowerCase();
    } else {
      for (const field of cfg.allowed) {
        const m = q.match(new RegExp(`\\b${field}\\s+(?:to|as|=|:)\\s+([^,;\\n]+)`, "i"));
        if (m && m[1].trim()) {
          patch[field] = m[1].trim();
        }
      }
      if (Object.keys(patch).length === 0) {
        const renameMatch = q.match(/\b(?:rename|change|update)\b[\s\S]*?\bto\s+([^,;\n]+)/i);
        if (renameMatch && renameMatch[1].trim()) {
          patch[cfg.labelField] = renameMatch[1].trim();
        }
      }
    }

    if (Object.keys(patch).length > 0) {
      try {
        const res = await executeCrudAction({
          action: `update_${entity}`,
          id: target.id,
          data: patch
        });
        return { isReport: false, text: formatMarkdownToHtml(res), rawContent: res };
      } catch (err) {
        return { isReport: false, text: formatCrudErrorHtml(err) };
      }
    }
  }

  return {
    isReport: false,
    text: `<p>✏️ To update a ${entity}, please specify what to change (e.g. <code>update employee brahma name to Brahma</code>) or use the <strong>Manage → ${entity.charAt(0).toUpperCase() + entity.slice(1)}s</strong> tab.</p>`
  };
}

function isExplicitWorkspaceQuery(query) {
  const q = (query || "").trim().toLowerCase();
  if (!q) return false;
  if (/\b(weekly|daily|monthly|hourly)\s+(report|summary|update|progress)\b/i.test(q)) return true;
  if (/\b(generate|show|give|create)\s+(me\s+)?(a\s+|the\s+)?(weekly|daily|team|project)?\s*report\b/i.test(q)) return true;
  if (/\b(today'?s\s+progress|show\s+blockers|hourly\s+updates?|team\s+updates?|log\s+update)\b/i.test(q)) return true;
  if (/^\s*(list|show|how\s+many)\s+(all\s+)?(employees?|members?|projects?|tasks?|subtasks?|blockers?)\b/i.test(q)) return true;
  return false;
}

function answerFromKbMatches(query, kbMatches) {
  const stopWords = new Set([
    "what", "whats", "who", "where", "when", "which", "how", "why",
    "is", "are", "was", "were", "the", "a", "an", "for", "of", "in",
    "on", "to", "from", "with", "and", "or", "me", "my", "tell", "give",
    "find", "show", "get", "please", "can", "you", "about", "this", "that"
  ]);
  const rawTokens = (query || "").toLowerCase().match(/[a-z0-9_.-]+/g) || [];
  const tokens = [...new Set(rawTokens.filter((t) => t.length >= 2 && !stopWords.has(t)))];

  const candidates = [];
  for (const m of kbMatches) {
    const docTitle = m.document_title || m.source_name || "Knowledge Doc";
    const sim = typeof m.similarity === "number" ? m.similarity : 0.4;
    const lines = String(m.content || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (/^Headers:\s*/i.test(line)) continue;
      const lower = line.toLowerCase();
      let hits = 0;
      for (const tok of tokens) {
        if (lower.includes(tok)) hits += 1;
      }
      if (hits > 0) {
        candidates.push({
          line,
          docTitle,
          sourceType: m.source_type || "text",
          hits,
          score: hits * 10 + sim
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  if (candidates.length > 0) {
    const top = candidates[0];
    // Check if structured "Key: Value | Key: Value" row
    if (top.line.includes(" | ") && top.line.includes(": ")) {
      const pairs = top.line.split(" | ").map((seg) => {
        const idx = seg.indexOf(":");
        if (idx === -1) return null;
        return { key: seg.slice(0, idx).trim(), val: seg.slice(idx + 1).trim() };
      }).filter(Boolean);

      // Find if user asked for a specific column/key
      const matchedFields = pairs.filter((p) => {
        const keyTokens = p.key.toLowerCase().split(/\s+/).filter((k) => k.length >= 3);
        return keyTokens.some((kt) => tokens.includes(kt));
      });

      const linesOut = [];
      if (matchedFields.length > 0) {
        linesOut.push(...matchedFields.map((f) => `**${f.key}:** ${f.val}`));
        linesOut.push("");
      }
      const details = pairs.map((p) => `- **${p.key}:** ${p.val}`).join("\n");
      linesOut.push(`**Full Record** *(from ${top.docTitle})*:\n${details}`);

      if (candidates.length > 1 && candidates[1].hits === top.hits) {
        linesOut.push(`\n**Also matching:**\n- ${candidates[1].line}`);
      }

      const md = `### 📚 Knowledge Base Answer\n\n${linesOut.join("\n")}`;
      return { isReport: false, text: formatMarkdownToHtml(md), rawContent: md };
    }

    const topLines = candidates.slice(0, 4).map((c, i) =>
      `${i + 1}. **${c.docTitle}**: ${c.line}`
    ).join("\n\n");
    const md = `### 📚 From Knowledge Base\n\n${topLines}`;
    return { isReport: false, text: formatMarkdownToHtml(md), rawContent: md };
  }

  const fallbackLines = kbMatches.slice(0, 3).map((m, i) =>
    `${i + 1}. **${m.document_title || "Knowledge Doc"}** (${m.source_type || "text"}):\n   ${(m.content || "").slice(0, 500)}`
  ).join("\n\n");
  const md = `### 📚 From Knowledge Base\n\n${fallbackLines}`;
  return { isReport: false, text: formatMarkdownToHtml(md), rawContent: md };
}

async function answerWithSmartEngine(query, llmError = null, githubWork = null, kbMatches = [], attachedFile = null) {
  if (attachedFile && attachedFile.extractedText) {
    const preview = attachedFile.extractedText.slice(0, 1200);
    const md = `### 📄 ${attachedFile.filename}\n\n**Summary:** ${attachedFile.summary || "File processed."}\n\n**Extracted Content Preview:**\n\`\`\`\n${preview}${attachedFile.extractedText.length > 1200 ? "\n..." : ""}\n\`\`\`\n\n*Tip: Enable OpenRouter, OpenAI, or Gemini in Settings to ask deep Q&A over this document.*`;
    return {
      isReport: false,
      text: formatMarkdownToHtml(md),
      rawContent: md
    };
  }

  const crudResponse = await handleSmartCrudIntent(query);
  if (crudResponse) return crudResponse;

  if (githubWork && (githubWork.commits.length > 0 || githubWork.warnings.length > 0 || githubWork.intent.contributor || githubWork.intent.sourceFilter === "github")) {
    const md = formatGitHubWorkMarkdown(githubWork);
    return {
      isReport: false,
      text: formatMarkdownToHtml(md),
      rawContent: md
    };
  }

  if (Array.isArray(kbMatches) && kbMatches.length > 0 && !isExplicitWorkspaceQuery(query)) {
    return answerFromKbMatches(query, kbMatches);
  }

  // Check if user is replying to a previous "provide details to create ..." prompt
  const lastAssistant = [...appState.chatHistory].reverse().find(m => m.role === "assistant");
  if (lastAssistant && /to create an employee, please provide/i.test(lastAssistant.content || "")) {
    const parts = query.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
    if (parts.length > 0 && !/\b(report|list|show|how many|cancel)\b/i.test(query)) {
      const name = parts[0].replace(/^(name\s*[:=]\s*)/i, "").trim();
      const role = parts[1] ? parts[1].replace(/^(role\s*[:=]\s*)/i, "").trim() : null;
      const email = parts.find(p => /@/.test(p))?.replace(/^(email\s*[:=]\s*)/i, "").trim() || null;
      const phone = parts.find(p => /^\+?[0-9\s-]{7,}$/.test(p)) || null;
      if (name) {
        try {
          const res = await executeCrudAction({
            action: "create_employee",
            data: { name, role: role && !/@/.test(role) ? role : null, email, phone }
          });
          return { isReport: false, text: formatMarkdownToHtml(res), rawContent: res };
        } catch (err) {
          return { isReport: false, text: formatCrudErrorHtml(err) };
        }
      }
    }
  }

  const q = query.trim().toLowerCase();

  // Inspect recent conversation history to identify referenced project/member
  let referencedProject = null;
  for (let i = appState.chatHistory.length - 1; i >= 0; i--) {
    const pastText = (appState.chatHistory[i].content || "").toLowerCase();
    for (const p of appState.projects) {
      if (p.name && pastText.includes(p.name.toLowerCase())) {
        referencedProject = p;
        break;
      }
    }
    if (referencedProject) break;
  }

  // Check if current query explicitly mentions a project
  for (const p of appState.projects) {
    if (p.name && q.includes(p.name.toLowerCase())) {
      referencedProject = p;
      break;
    }
  }

  // 1. Task Follow-up or Query: "what are task done and pending" / "list tasks"
  if (
    q.includes("task") || 
    q.includes("pending") || 
    q.includes("done") || 
    q.includes("to-do") || 
    q.includes("working on")
  ) {
    if (referencedProject) {
      const projTasks = appState.tasks.filter(t => t.project_id === referencedProject.id);
      const projUpdates = appState.updates.filter(u => u.project?.toLowerCase() === referencedProject.name.toLowerCase());
      
      const doneTasks = projTasks.filter(t => t.status?.toLowerCase() === "completed" || t.status?.toLowerCase() === "done");
      const pendingTasks = projTasks.filter(t => t.status?.toLowerCase() !== "completed" && t.status?.toLowerCase() !== "done");

      let text = `<p>📋 Task Status for <strong>${escapeHtml(referencedProject.name)}</strong> (${referencedProject.key || 'Project'}):</p>`;
      text += `<p style="margin-top:4px; font-size:11.5px; color:var(--text-muted);">Current Project Status: <strong>${escapeHtml(referencedProject.status || 'Planning')}</strong></p>`;

      if (projTasks.length === 0 && projUpdates.length === 0) {
        text += `
          <div style="background:var(--bg-muted); border:1px solid var(--border); border-radius:6px; padding:8px 10px; margin-top:6px;">
            <p><strong>0 Tasks Recorded</strong> for this project in the database.</p>
            <p style="margin-top:4px; font-size:11px; color:var(--text-muted);">• Done: <strong>0</strong> | Pending / To Do: <strong>0</strong></p>
            <p style="margin-top:4px; font-size:11px; color:var(--text-muted);">💡 You can log new hourly progress or tasks in the <strong>"Log Update"</strong> tab!</p>
          </div>
        `;
      } else {
        text += `<ul style="margin-top:6px; padding-left:18px; line-height:1.5;">`;
        projTasks.forEach(t => {
          text += `<li><strong>${escapeHtml(t.title)}</strong> — <span class="badge-status ${escapeHtml((t.status||'to-do').replace(/\s+/g, '_'))}">${escapeHtml(t.status || 'to-do')}</span>${t.assignee ? ` (Assignee: ${escapeHtml(t.assignee)})` : ''}</li>`;
        });
        text += `</ul>`;
      }
      return { isReport: false, text };
    } else {
      // General tasks query
      let text = `<p>📋 Workspace Tasks (${appState.tasks.length} total):</p>`;
      text += `<ul style="margin-top:6px; padding-left:18px; line-height:1.5;">`;
      appState.tasks.forEach(t => {
        const p = appState.projects.find(proj => proj.id === t.project_id);
        text += `<li><strong>${escapeHtml(t.title)}</strong> [${p ? escapeHtml(p.name) : 'General'}] — <span class="badge-status Review">${escapeHtml(t.status || 'to-do')}</span>${t.assignee ? ` (${escapeHtml(t.assignee)})` : ''}</li>`;
      });
      text += `</ul>`;
      return { isReport: false, text };
    }
  }

  // 2. Member Queries: "how many members", "list employees"
  if (q.includes("member") || q.includes("employee") || /how\s+(many\s+)?(member|employee)/.test(q)) {
    const count = appState.employees.length;
    let text = `<p>👋 There are currently <strong>${count} team members</strong> in your workspace:</p>`;
    text += `<ul style="margin-top:6px; padding-left:18px; line-height:1.5;">`;
    appState.employees.forEach(emp => {
      text += `<li><strong>${escapeHtml(emp.name)}</strong>${emp.role ? ` — <em>${escapeHtml(emp.role)}</em>` : ''}${emp.email ? ` (<a href="mailto:${escapeHtml(emp.email)}" style="color:var(--primary);">${escapeHtml(emp.email)}</a>)` : ''}</li>`;
    });
    text += `</ul>`;
    return { isReport: false, text };
  }

  // 3. Project Queries: "status of atloom", "list projects"
  if (referencedProject && (q.includes("status") || q.includes("detail") || q.includes("project"))) {
    let text = `<p>📁 <strong>${escapeHtml(referencedProject.name)}</strong> [${escapeHtml(referencedProject.key || 'Key')}]:</p>`;
    text += `<ul style="margin-top:4px; padding-left:18px; line-height:1.5;">`;
    text += `<li>Status: <strong>${escapeHtml(referencedProject.status || 'Planning')}</strong></li>`;
    if (referencedProject.start_date) text += `<li>Start Date: <strong>${escapeHtml(referencedProject.start_date)}</strong></li>`;
    if (referencedProject.deadline) text += `<li>Deadline: <strong>${escapeHtml(referencedProject.deadline)}</strong></li>`;
    text += `</ul>`;
    return { isReport: false, text };
  }

  if (q.includes("project") && !q.includes("report")) {
    const count = appState.projects.length;
    let text = `<p>📁 You have <strong>${count} active projects</strong> in your workspace:</p>`;
    text += `<ul style="margin-top:6px; padding-left:18px; line-height:1.5;">`;
    appState.projects.forEach(p => {
      text += `<li><strong>${escapeHtml(p.name)}</strong> ${p.key ? `<code>[${escapeHtml(p.key)}]</code>` : ''} — <span class="badge-status Review">${escapeHtml(p.status || 'Active')}</span></li>`;
    });
    text += `</ul>`;
    return { isReport: false, text };
  }

  // 4. Subtasks query
  if (q.includes("subtask") || q.includes("sub-task")) {
    let text = `<p>🔹 Workspace Subtasks (${appState.subtasks.length} total):</p>`;
    if (appState.subtasks.length === 0) {
      text += `<p style="margin-top:4px; color:var(--text-muted);">No subtasks recorded yet. You can create one in the <strong>Manage → Subtasks</strong> tab or ask me: <code>create subtask Design API for task ...</code></p>`;
    } else {
      text += `<ul style="margin-top:6px; padding-left:18px; line-height:1.5;">`;
      appState.subtasks.forEach(s => {
        const parent = appState.tasks.find(t => Number(t.id) === Number(s.task_id));
        text += `<li><strong>${escapeHtml(s.title)}</strong>${parent ? ` [${escapeHtml(parent.title)}]` : ''} — <span class="badge-status Review">${escapeHtml(s.status || 'to-do')}</span></li>`;
      });
      text += `</ul>`;
    }
    return { isReport: false, text };
  }

  // 5. Greetings
  if (/^(hi|hello|hey|greetings)/i.test(q)) {
    return {
      isReport: false,
      text: `<p>👋 <strong>Hello! I am TeamPulse AI</strong>. I am synced with your <strong>${appState.employees.length} team members</strong>, <strong>${appState.projects.length} projects</strong>, and <strong>${appState.tasks.length} tasks</strong>. Ask me any question, manage records, or request a report!</p>`
    };
  }

  // 6. Explicit Report Queries ONLY
  if (/\b(report|summary|blockers?|progress|weekly|breakdown|today'?s|yesterday'?s)\b/i.test(q)) {
    return buildSmartStructuredReport(query);
  }

  // 7. Conversational Agent Fallback (never dump an empty report card for normal chat!)
  const llmNote = llmError
    ? `<p style="margin-top:6px; font-size:11px; color:#b91c1c;">⚠️ AI Provider (${escapeHtml(appState.aiProvider)}) unavailable: ${escapeHtml(llmError)}. Check your API key in <strong>Settings</strong>.</p>`
    : "";

  return {
    isReport: false,
    text: `<p>🤖 I'm your <strong>TeamPulse AI Agent</strong>. Here's what I can help you with right now:</p>
           <ul style="margin-top:6px; padding-left:18px; line-height:1.5;">
             <li><strong>Employees / Projects / Tasks / Subtasks:</strong> Ask to create, list, or delete (e.g. <em>"create employee Rahul, role Developer, email rahul@example.com"</em>) or use the <strong>Manage</strong> tab.</li>
             <li><strong>Workspace Status:</strong> Ask <em>"how many members?"</em>, <em>"list projects"</em>, or <em>"what tasks are pending?"</em>.</li>
             <li><strong>Reports:</strong> Ask <em>"generate weekly report"</em> or <em>"show blockers"</em>.</li>
           </ul>
           ${llmNote}`
  };
}

// -------------------------------------------------------------
// 8. STRUCTURED REPORT GENERATOR
// -------------------------------------------------------------
function filterUpdatesForQuery(userQuery) {
  const queryLower = userQuery.toLowerCase();

  let targetProject = appState.activeFilterProject;
  if (targetProject === "all") {
    for (const p of appState.projects) {
      if (p.name && queryLower.includes(p.name.toLowerCase())) {
        targetProject = p.name;
        break;
      }
    }
    if (targetProject === "all") {
      for (const u of appState.updates) {
        if (u.project && queryLower.includes(u.project.toLowerCase())) {
          targetProject = u.project;
          break;
        }
      }
    }
  }

  const { dateFrom, dateTo, periodLabel } = resolveDateRange(queryLower);

  let filtered = appState.updates.filter(item => {
    if (targetProject !== "all" && item.project?.toLowerCase() !== targetProject.toLowerCase()) {
      return false;
    }
    const itemDate = new Date(item.timestamp || item.date);
    if (dateFrom && itemDate < dateFrom) return false;
    if (dateTo && itemDate > dateTo) return false;
    if (queryLower.includes("blocker") && item.status !== "Blocked" && !item.blockers) {
      return false;
    }
    return true;
  });

  filtered.sort((a, b) => new Date(b.timestamp || b.date) - new Date(a.timestamp || a.date));

  const metrics = {
    total: filtered.length,
    completed: filtered.filter(u => u.status === "Completed").length,
    inProgress: filtered.filter(u => u.status === "In Progress").length,
    blocked: filtered.filter(u => u.status === "Blocked" || (u.blockers && u.blockers.trim().length > 0)).length,
    review: filtered.filter(u => u.status === "Review").length
  };

  return { filteredUpdates: filtered, targetProject: targetProject === "all" ? "All Projects" : targetProject, periodLabel, metrics };
}

function resolveDateRange(query) {
  const now = new Date();
  let dateFrom = null;
  let dateTo = null;
  let periodLabel = "All time";

  if (query.includes("today")) {
    dateFrom = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    dateTo = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
    periodLabel = "Today";
  } else if (query.includes("yesterday")) {
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    dateFrom = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate(), 0, 0, 0);
    dateTo = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate(), 23, 59, 59);
    periodLabel = "Yesterday";
  } else if (query.includes("week") || query.includes("weekly")) {
    const day = now.getDay();
    const diff = now.getDate() - day + (day === 0 ? -6 : 1);
    dateFrom = new Date(now.setDate(diff));
    dateFrom.setHours(0, 0, 0, 0);
    dateTo = new Date();
    periodLabel = "This Week";
  } else if (appState.activeDatePreset === "custom" && (appState.filterDateFrom || appState.filterDateTo)) {
    if (appState.filterDateFrom) dateFrom = new Date(`${appState.filterDateFrom}T00:00:00`);
    if (appState.filterDateTo) dateTo = new Date(`${appState.filterDateTo}T23:59:59`);
    periodLabel = `From ${appState.filterDateFrom || 'Start'} to ${appState.filterDateTo || 'Now'}`;
  } else if (appState.activeDatePreset === "this_week") {
    const day = now.getDay();
    const diff = now.getDate() - day + (day === 0 ? -6 : 1);
    dateFrom = new Date(now.setDate(diff));
    dateFrom.setHours(0, 0, 0, 0);
    dateTo = new Date();
    periodLabel = "This Week";
  }

  const dateMatch = query.match(/from\s+([0-9]{4}-[0-9]{2}-[0-9]{2})\s+to\s+([0-9]{4}-[0-9]{2}-[0-9]{2})/i);
  if (dateMatch) {
    dateFrom = new Date(`${dateMatch[1]}T00:00:00`);
    dateTo = new Date(`${dateMatch[2]}T23:59:59`);
    periodLabel = `From ${dateMatch[1]} to ${dateMatch[2]}`;
  }

  return { dateFrom, dateTo, periodLabel };
}

function buildSmartStructuredReport(query) {
  const { filteredUpdates, targetProject, periodLabel, metrics } = filterUpdatesForQuery(query);
  const title = query.toLowerCase().includes("weekly") 
    ? `Weekly Status Report: ${targetProject}`
    : `Team Update Report: ${targetProject}`;

  if (filteredUpdates.length === 0) {
    return {
      isReport: true,
      title,
      scope: targetProject,
      period: periodLabel,
      metrics,
      filteredUpdates,
      htmlBody: `
        <div style="padding: 10px; background: var(--bg-muted); border-radius: 6px; text-align: center; color: var(--text-muted);">
          <p>No hourly team updates recorded for <strong>${escapeHtml(targetProject)}</strong> during <strong>${escapeHtml(periodLabel)}</strong>.</p>
          <p style="margin-top: 6px; font-size: 11px;">You have <strong>${appState.employees.length} team members</strong> and <strong>${appState.projects.length} projects</strong>. Click <strong>"Log Update"</strong> to record team progress.</p>
        </div>
      `,
      markdownBody: `# ${title}\n\nNo updates recorded for ${targetProject} during ${periodLabel}.`
    };
  }

  const byMember = {};
  filteredUpdates.forEach(u => {
    const m = u.member || "Team";
    if (!byMember[m]) byMember[m] = [];
    byMember[m].push(u);
  });

  const blockersList = filteredUpdates.filter(u => u.status === "Blocked" || (u.blockers && u.blockers.trim().length > 0));
  const completionRate = metrics.total > 0 ? Math.round((metrics.completed / metrics.total) * 100) : 0;

  let html = `<div style="display:flex; flex-direction:column; gap:8px;">`;
  html += `
    <p><strong>Executive Summary:</strong> Over <em>${escapeHtml(periodLabel)}</em>, the team logged <strong>${metrics.total} updates</strong> with a <strong>${completionRate}% completion rate</strong>. ${metrics.blocked > 0 ? `⚠️ <span style="color:#ef4444; font-weight:600;">${metrics.blocked} item(s) are currently blocked.</span>` : `✅ No critical blockers reported.`}</p>
  `;

  if (blockersList.length > 0) {
    html += `
      <div style="background:#fef2f2; border-left:3px solid #ef4444; padding:8px 10px; border-radius:4px;">
        <h4 style="color:#b91c1c; font-size:12px; margin-bottom:4px;">⚠️ Active Blockers & Attention Needed</h4>
        <ul style="margin:0; padding-left:16px; font-size:11.5px; color:#7f1d1d;">
          ${blockersList.map(b => `
            <li><strong>${escapeHtml(b.member)}</strong> (${escapeHtml(b.project)}): ${escapeHtml(b.blockers || b.tasks)}</li>
          `).join("")}
        </ul>
      </div>
    `;
  }

  const cleanTaskSummaryText = (raw) => {
    return String(raw || "")
      .replace(/^\[(Drag\s*&\s*Drop|AI\s*Agent)\]\s*/i, "")
      .replace(/:\s*(to-do|on-going|review|deploy|completed|on-hold|in progress)\s*→\s*(to-do|on-going|review|deploy|completed|on-hold|in progress)\s*$/i, "")
      .trim();
  };

  html += `<h4 style="margin-top:6px; font-size:12px; font-weight:600; color:var(--text-main);">👥 Team Updates</h4>`;
  let markdown = "";

  for (const [memberName, items] of Object.entries(byMember)) {
    const byProject = {};
    items.forEach(it => {
      const p = it.project || "General";
      if (!byProject[p]) byProject[p] = [];
      byProject[p].push(it);
    });

    html += `
      <div style="background:var(--bg-muted); border:1px solid var(--border); border-radius:6px; padding:8px 10px; margin-bottom:4px;">
        <div style="margin-bottom:4px;">
          <strong style="color:var(--primary); font-size:12.5px;">${escapeHtml(memberName)}:</strong>
        </div>
        ${Object.entries(byProject).map(([projName, pItems]) => {
          const uniqueTasks = Array.from(new Set(pItems.map(x => cleanTaskSummaryText(x.tasks)).filter(Boolean)));
          return `
            <div style="margin-top:4px;">
              <div style="font-size:11.5px; font-weight:600; color:var(--text-main);">${escapeHtml(projName)}:</div>
              <ol style="margin:2px 0 0 0; padding-left:18px; font-size:11.5px;">
                ${uniqueTasks.map(t => `<li>${escapeHtml(t)}</li>`).join("")}
              </ol>
            </div>
          `;
        }).join("")}
      </div>
    `;

    markdown += `*${memberName}*:\n`;
    for (const [projName, pItems] of Object.entries(byProject)) {
      const uniqueTasks = Array.from(new Set(pItems.map(x => cleanTaskSummaryText(x.tasks)).filter(Boolean)));
      markdown += `${projName}:\n`;
      uniqueTasks.forEach((t, idx) => {
        markdown += `${idx + 1}. ${t}\n`;
      });
    }
    markdown += `\n`;
  }

  html += `</div>`;

  return {
    isReport: true,
    title,
    scope: targetProject,
    period: periodLabel,
    metrics,
    filteredUpdates,
    htmlBody: html,
    markdownBody: markdown
  };
}

// -------------------------------------------------------------
// 9. CHAT MESSAGE RENDERING
// -------------------------------------------------------------
function appendUserBubble(text, time, shouldScroll = true) {
  const container = document.getElementById("chatMessages");
  const msgEl = document.createElement("div");
  msgEl.className = "chat-message user";
  msgEl.innerHTML = `
    <div class="bubble">
      <div class="bubble-header">
        <span class="bubble-time">${time}</span>
      </div>
      <div>${escapeHtml(text).replace(/\n/g, '<br>')}</div>
    </div>
  `;
  msgEl.querySelectorAll(".js-open-manage").forEach(btn => {
    btn.addEventListener("click", () => {
      const manageTab = document.querySelector('[data-tab="tab-manage"]');
      if (manageTab) manageTab.click();
      setTimeout(() => document.getElementById("authEmail")?.focus(), 100);
    });
  });

  container.appendChild(msgEl);
  if (shouldScroll) container.scrollTop = container.scrollHeight;
}

function appendThinkingBubble() {
  const container = document.getElementById("chatMessages");
  const id = `thinking_${Date.now()}`;
  const el = document.createElement("div");
  el.id = id;
  el.className = "chat-message assistant";
  el.innerHTML = `
    <div class="avatar-bot">AI</div>
    <div class="bubble">
      <em>Consulting workspace database & generating response... ⏳</em>
    </div>
  `;
  container.appendChild(el);
  return id;
}

function removeThinkingBubble(id) {
  const el = document.getElementById(id);
  if (el) el.remove();
}

function appendAssistantBubble(htmlContent, time, shouldScroll = true, rawText = "") {
  const container = document.getElementById("chatMessages");
  const msgEl = document.createElement("div");
  msgEl.className = "chat-message assistant";
  msgEl.innerHTML = `
    <div class="avatar-bot">AI</div>
    <div class="bubble">
      <div class="bubble-header">
        <strong>TeamPulse Agent</strong>
        <span class="bubble-time">${time}</span>
      </div>
      <div class="bubble-body">${htmlContent}</div>
      <div class="report-actions bubble-actions">
        <button type="button" class="btn-report-action js-copy-manager">📋 Copy</button>
      </div>
    </div>
  `;

  const copyBtn = msgEl.querySelector(".js-copy-manager");
  if (copyBtn) {
    copyBtn.addEventListener("click", () => {
      const bodyEl = msgEl.querySelector(".bubble-body");
      const textToCopy = rawText
        ? formatPlainTextForManager(rawText)
        : (bodyEl?.innerText || "").trim();
      navigator.clipboard.writeText(textToCopy);
      showToast("✅ Copied message for manager!");
    });
  }

  msgEl.querySelectorAll(".js-open-manage").forEach(btn => {
    btn.addEventListener("click", () => {
      const manageTab = document.querySelector('[data-tab="tab-manage"]');
      if (manageTab) manageTab.click();
      setTimeout(() => document.getElementById("authEmail")?.focus(), 100);
    });
  });

  container.appendChild(msgEl);
  if (shouldScroll) container.scrollTop = container.scrollHeight;
}

function appendAssistantReportBubble(reportData, time, shouldScroll = true) {
  const container = document.getElementById("chatMessages");
  const msgEl = document.createElement("div");
  msgEl.className = "chat-message assistant";

  let metricsHtml = `
    <div class="report-metrics-grid">
      <div class="metric-card">
        <div class="metric-val">${reportData.metrics.total}</div>
        <div class="metric-lbl">Updates</div>
      </div>
      <div class="metric-card">
        <div class="metric-val green">${reportData.metrics.completed}</div>
        <div class="metric-lbl">Done</div>
      </div>
      <div class="metric-card">
        <div class="metric-val amber">${reportData.metrics.inProgress}</div>
        <div class="metric-lbl">In Progress</div>
      </div>
      <div class="metric-card">
        <div class="metric-val red">${reportData.metrics.blocked}</div>
        <div class="metric-lbl">Blocked</div>
      </div>
    </div>
  `;

  msgEl.innerHTML = `
    <div class="avatar-bot">AI</div>
    <div class="bubble report-content" style="max-width: 100%;">
      <div class="bubble-header">
        <strong>📊 ${escapeHtml(reportData.title)}</strong>
        <span class="bubble-time">${time}</span>
      </div>
      <p style="font-size: 11px; color: var(--text-muted); margin-bottom: 6px;">Scope: <strong>${escapeHtml(reportData.scope)}</strong> | Period: <strong>${escapeHtml(reportData.period)}</strong></p>
      ${metricsHtml}
      <div>${reportData.htmlBody}</div>
      <div class="report-actions">
        <button class="btn-report-action" data-action="manager">📤 Copy</button>
        <button class="btn-report-action" data-action="copy">📋 Copy .MD</button>
        <button class="btn-report-action" data-action="markdown">📥 Download .MD</button>
        <button class="btn-report-action" data-action="csv">📊 Export CSV</button>
      </div>
    </div>
  `;

  msgEl.querySelectorAll(".btn-report-action").forEach(btn => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      if (action === "manager") {
        const cleanText = formatPlainTextForManager(reportData.markdownBody || msgEl.innerText);
        navigator.clipboard.writeText(cleanText);
        showToast("✅ Copied message for manager!");
      } else if (action === "copy") {
        navigator.clipboard.writeText(reportData.markdownBody);
        showToast("Report copied to clipboard!");
      } else if (action === "markdown") {
        downloadFile(`${reportData.title.replace(/\s+/g, '_')}.md`, reportData.markdownBody, "text/markdown");
      } else if (action === "csv") {
        exportFilteredCsv(reportData.filteredUpdates);
      }
    });
  });

  msgEl.querySelectorAll(".js-open-manage").forEach(btn => {
    btn.addEventListener("click", () => {
      const manageTab = document.querySelector('[data-tab="tab-manage"]');
      if (manageTab) manageTab.click();
      setTimeout(() => document.getElementById("authEmail")?.focus(), 100);
    });
  });

  container.appendChild(msgEl);
  if (shouldScroll) container.scrollTop = container.scrollHeight;
}

// -------------------------------------------------------------
// 10. LOG UPDATE (FORM & NATURAL LANGUAGE PARSER)
// -------------------------------------------------------------
function initLogForm() {
  const form = document.getElementById("logUpdateForm");
  const logDate = document.getElementById("logDate");
  const nlInput = document.getElementById("nlInput");
  const btnParseNl = document.getElementById("btnParseNl");
  const btnLaunchStandup = document.getElementById("btnLaunchStandup");

  if (btnLaunchStandup) {
    btnLaunchStandup.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "OPEN_REMINDER_POPUP" });
    });
  }

  const now = new Date();
  const localIso = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  if (logDate) logDate.value = localIso;

  form.addEventListener("submit", (e) => {
    e.preventDefault();

    const member = document.getElementById("logMember").value.trim();
    const project = document.getElementById("logProject").value.trim();
    const status = document.getElementById("logStatus").value;
    const tasks = document.getElementById("logTasks").value.trim();
    const blockers = document.getElementById("logBlockers").value.trim();
    const dateVal = document.getElementById("logDate").value || new Date().toISOString();

    const newUpdate = {
      id: `upd_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      member,
      project,
      status,
      tasks,
      blockers,
      date: dateVal,
      timestamp: new Date(dateVal).toISOString()
    };

    appState.updates.unshift(newUpdate);
    saveUpdates();

    form.reset();
    if (logDate) logDate.value = localIso;

    showToast("✅ Hourly team update logged!");
    chrome.runtime.sendMessage({ type: "CLEAR_BADGE" });

    const tabHistory = document.querySelector('[data-tab="tab-history"]');
    if (tabHistory) tabHistory.click();
  });

  if (btnParseNl) {
    btnParseNl.addEventListener("click", () => {
      const text = nlInput.value.trim();
      if (!text) {
        showToast("Please enter text to parse.");
        return;
      }

      const parsedEntries = parseNaturalLanguageUpdates(text);
      if (parsedEntries.length > 0) {
        parsedEntries.forEach(entry => appState.updates.unshift(entry));
        saveUpdates();
        nlInput.value = "";
        showToast(`✨ Logged ${parsedEntries.length} update(s)!`);
        chrome.runtime.sendMessage({ type: "CLEAR_BADGE" });

        const tabHistory = document.querySelector('[data-tab="tab-history"]');
        if (tabHistory) tabHistory.click();
      } else {
        showToast("Could not parse. Please use the form.");
      }
    });
  }
}

function parseNaturalLanguageUpdates(text) {
  const sentences = text.split(/[.\n;]+/).map(s => s.trim()).filter(Boolean);
  const results = [];
  const nowIso = new Date().toISOString();

  sentences.forEach((sentence) => {
    let status = "In Progress";
    let blockers = "";

    if (/blocked|stuck|waiting|issue|error|fail/i.test(sentence)) {
      status = "Blocked";
      const match = sentence.match(/(?:blocked|stuck|waiting)\s+(?:on|for|by)?\s*([^.]+)/i);
      if (match) blockers = match[1].trim();
    } else if (/done|finish|completed|merged|deployed|resolved/i.test(sentence)) {
      status = "Completed";
    } else if (/review|testing|qa/i.test(sentence)) {
      status = "Review";
    }

    let project = appState.projects[0]?.name || "General";
    for (const p of appState.projects) {
      if (sentence.toLowerCase().includes(p.name.toLowerCase())) {
        project = p.name;
        break;
      }
    }

    let member = "";
    for (const emp of appState.employees) {
      if (sentence.toLowerCase().includes(emp.name.toLowerCase())) {
        member = emp.name;
        break;
      }
    }

    if (!member) {
      const firstWord = sentence.split(" ")[0];
      member = firstWord.charAt(0).toUpperCase() + firstWord.slice(1);
    }

    results.push({
      id: `upd_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      member,
      project,
      status,
      tasks: sentence,
      blockers,
      date: nowIso.slice(0, 16),
      timestamp: nowIso
    });
  });

  return results;
}

// -------------------------------------------------------------
// 11B. MANAGE TAB (AUTH + FULL CRUD FOR EMPLOYEES, PROJECTS, TASKS, SUBTASKS)
// -------------------------------------------------------------
let manageState = {
  activeEntity: "employees",
  editingId: null
};

function initManageView() {
  const authForm = document.getElementById("authLoginForm");
  const btnSignOut = document.getElementById("btnSignOut");
  const subtabs = document.querySelectorAll(".manage-subtab");
  const entityForm = document.getElementById("manageEntityForm");
  const btnCancelEdit = document.getElementById("btnManageCancelEdit");
  const searchInput = document.getElementById("manageSearchInput");

  renderAuthBar();

  if (authForm) {
    authForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("authEmail").value.trim();
      const password = document.getElementById("authPassword").value;
      if (!email || !password) return;

      const btn = document.getElementById("btnSignIn");
      if (btn) btn.disabled = true;
      try {
        const res = await fetch(`${SUPABASE_CONFIG.url}/auth/v1/token?grant_type=password`, {
          method: "POST",
          headers: {
            "apikey": SUPABASE_CONFIG.key,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ email, password })
        });
        const data = await res.json();
        if (!res.ok || !data.access_token) {
          throw new Error(data.error_description || data.msg || "Sign in failed");
        }
        const nowSec = Math.floor(Date.now() / 1000);
        appState.session = {
          access_token: data.access_token,
          refresh_token: data.refresh_token,
          user: data.user,
          expires_at: data.expires_at || (nowSec + (data.expires_in || 3600))
        };
        chrome.storage.local.set({ supabaseSession: appState.session });
        authForm.reset();
        renderAuthBar();
        await syncSupabaseData();
        showToast("✅ Signed in to Supabase!");
      } catch (err) {
        showToast(`⚠️ ${err.message}`);
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }

  if (btnSignOut) {
    btnSignOut.addEventListener("click", () => {
      appState.session = null;
      chrome.storage.local.remove("supabaseSession");
      renderAuthBar();
      showToast("Signed out.");
    });
  }

  subtabs.forEach(tab => {
    tab.addEventListener("click", () => {
      subtabs.forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      manageState.activeEntity = tab.dataset.entity;
      manageState.editingId = null;
      updateManageProjectFilter();
      renderManageForm();
      renderManageList();
    });
  });

  if (btnCancelEdit) {
    btnCancelEdit.addEventListener("click", () => {
      manageState.editingId = null;
      renderManageForm();
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", renderManageList);
  }

  const projFilter = document.getElementById("manageProjectFilter");
  if (projFilter) {
    projFilter.addEventListener("change", renderManageList);
  }

  if (entityForm) {
    entityForm.addEventListener("submit", handleManageFormSubmit);
  }

  updateManageProjectFilter();
  renderManageForm();
  renderManageList();
}

function renderAuthBar() {
  const signedOutEl = document.getElementById("authSignedOutView");
  const signedInEl = document.getElementById("authSignedInView");
  const emailLabel = document.getElementById("authUserEmail");
  if (!signedOutEl || !signedInEl) return;

  if (appState.session?.user?.email) {
    signedOutEl.classList.add("hidden");
    signedInEl.classList.remove("hidden");
    if (emailLabel) emailLabel.textContent = `🟢 ${appState.session.user.email}`;
  } else {
    signedOutEl.classList.remove("hidden");
    signedInEl.classList.add("hidden");
  }
}

function renderManageForm(record = null) {
  const fieldsEl = document.getElementById("manageFormFields");
  const titleEl = document.getElementById("manageFormTitle");
  const submitBtn = document.getElementById("btnManageSubmit");
  const cancelBtn = document.getElementById("btnManageCancelEdit");
  if (!fieldsEl) return;

  const entity = manageState.activeEntity;
  const isEdit = Boolean(record);
  const labels = {
    employees: "Employee",
    projects: "Project",
    tasks: "Task",
    subtasks: "Subtask"
  };

  if (titleEl) titleEl.textContent = `${isEdit ? "✏️ Edit" : "➕ Add"} ${labels[entity]}`;
  if (submitBtn) submitBtn.textContent = isEdit ? "Save Changes" : `Create ${labels[entity]}`;
  if (cancelBtn) cancelBtn.classList.toggle("hidden", !isEdit);

  if (entity === "employees") {
    fieldsEl.innerHTML = `
      <div class="form-group">
        <label for="mEmpName">Name *</label>
        <input type="text" id="mEmpName" class="form-input" value="${escapeHtml(record?.name || "")}" placeholder="e.g. Rahul Sharma" required>
      </div>
      <div class="form-row">
        <div class="form-group flex-1">
          <label for="mEmpRole">Role</label>
          <input type="text" id="mEmpRole" class="form-input" value="${escapeHtml(record?.role || "")}" placeholder="e.g. Web Developer">
        </div>
        <div class="form-group flex-1">
          <label for="mEmpPhone">Phone</label>
          <input type="text" id="mEmpPhone" class="form-input" value="${escapeHtml(record?.phone || "")}" placeholder="Optional">
        </div>
      </div>
      <div class="form-row">
        <div class="form-group flex-1">
          <label for="mEmpEmail">Email</label>
          <input type="email" id="mEmpEmail" class="form-input" value="${escapeHtml(record?.email || "")}" placeholder="name@company.com">
        </div>
        <div class="form-group flex-1">
          <label for="mEmpGithub">GitHub Username</label>
          <input type="text" id="mEmpGithub" class="form-input" value="${escapeHtml(record?.github_username || "")}" placeholder="e.g. rakesh-dev">
        </div>
      </div>
    `;
  } else if (entity === "projects") {
    fieldsEl.innerHTML = `
      <div class="form-row">
        <div class="form-group flex-1">
          <label for="mProjName">Project Name *</label>
          <input type="text" id="mProjName" class="form-input" value="${escapeHtml(record?.name || "")}" placeholder="e.g. TeamPulse App" required>
        </div>
        <div class="form-group" style="width: 110px;">
          <label for="mProjKey">Key</label>
          <input type="text" id="mProjKey" class="form-input" value="${escapeHtml(record?.key || "")}" placeholder="AUTO">
        </div>
      </div>
      <div class="form-row">
        <div class="form-group flex-1">
          <label for="mProjStatus">Status</label>
          <select id="mProjStatus" class="form-select">
            ${["Planning", "Active", "In Progress", "On Hold", "Completed"].map(s =>
              `<option value="${s}" ${(record?.status || "Planning") === s ? "selected" : ""}>${s}</option>`
            ).join("")}
          </select>
        </div>
        <div class="form-group flex-1">
          <label for="mProjDeadline">Deadline</label>
          <input type="date" id="mProjDeadline" class="form-input" value="${escapeHtml(record?.deadline || "")}">
        </div>
      </div>
      <div class="form-row">
        <div class="form-group flex-1">
          <label for="mProjGithubRepo">GitHub Repo (owner/repo or URL)</label>
          <input type="text" id="mProjGithubRepo" class="form-input" value="${escapeHtml(record?.github_repo || "")}" placeholder="e.g. org/private-repo">
        </div>
        <div class="form-group" style="width: 120px;">
          <label for="mProjGithubBranch">Branch (opt)</label>
          <input type="text" id="mProjGithubBranch" class="form-input" value="${escapeHtml(record?.github_branch || "")}" placeholder="default">
        </div>
      </div>
      <div class="form-group">
        <label for="mProjDesc">Description</label>
        <input type="text" id="mProjDesc" class="form-input" value="${escapeHtml(record?.description || "")}" placeholder="Optional summary">
      </div>
      <div class="form-group">
        <label>Team Members</label>
        <div id="mProjMembers" style="display:flex; gap:8px; flex-wrap:wrap; padding:6px 8px; border:1px solid var(--border); border-radius:6px; background:var(--bg-main); font-size:12px;">
          ${appState.employees.length === 0
            ? `<span style="color:var(--text-muted);">No employees yet</span>`
            : appState.employees.map(emp => {
                const checked = record
                  ? appState.projectMembers.some(pm => String(pm.project_id) === String(record.id) && String(pm.employee_id) === String(emp.id))
                  : false;
                return `<label style="display:inline-flex; align-items:center; gap:4px; margin:0; font-weight:400;"><input type="checkbox" value="${emp.id}" ${checked ? "checked" : ""}> ${escapeHtml(emp.name)}</label>`;
              }).join("")}
        </div>
      </div>
    `;
  } else if (entity === "tasks") {
    const projectOptions = appState.projects.map(p =>
      `<option value="${p.id}" ${Number(record?.project_id) === Number(p.id) ? "selected" : ""}>${escapeHtml(p.name)}</option>`
    ).join("");
    const assigneeOptions = `<option value="">Unassigned</option>` + appState.employees.map(e =>
      `<option value="${escapeHtml(e.name)}" ${record?.assignee === e.name ? "selected" : ""}>${escapeHtml(e.name)}</option>`
    ).join("");

    fieldsEl.innerHTML = `
      <div class="form-group">
        <label for="mTaskTitle">Task Title *</label>
        <input type="text" id="mTaskTitle" class="form-input" value="${escapeHtml(record?.title || "")}" placeholder="e.g. Implement auth flow" required>
      </div>
      <div class="form-row">
        <div class="form-group flex-1">
          <label for="mTaskProject">Project</label>
          <select id="mTaskProject" class="form-select">${projectOptions || '<option value="">No Projects</option>'}</select>
        </div>
        <div class="form-group flex-1">
          <label for="mTaskAssignee">Assignee</label>
          <select id="mTaskAssignee" class="form-select">${assigneeOptions}</select>
        </div>
      </div>
      <div class="form-row">
        <div class="form-group flex-1">
          <label for="mTaskStatus">Status</label>
          <select id="mTaskStatus" class="form-select">
            ${["to-do", "on-going", "review", "deploy", "completed", "on-hold"].map(s =>
              `<option value="${s}" ${(record?.status || "to-do") === s ? "selected" : ""}>${s}</option>`
            ).join("")}
          </select>
        </div>
        <div class="form-group flex-1">
          <label for="mTaskPriority">Priority</label>
          <select id="mTaskPriority" class="form-select">
            ${["Low", "Medium", "High", "Urgent"].map(p =>
              `<option value="${p}" ${(record?.priority || "Medium") === p ? "selected" : ""}>${p}</option>`
            ).join("")}
          </select>
        </div>
      </div>
    `;
  } else if (entity === "subtasks") {
    const taskOptions = appState.tasks.map(t =>
      `<option value="${t.id}" ${Number(record?.task_id) === Number(t.id) ? "selected" : ""}>${escapeHtml(t.title)}</option>`
    ).join("");

    fieldsEl.innerHTML = `
      <div class="form-group">
        <label for="mSubTitle">Subtask Title *</label>
        <input type="text" id="mSubTitle" class="form-input" value="${escapeHtml(record?.title || "")}" placeholder="e.g. Add validation schema" required>
      </div>
      <div class="form-group">
        <label for="mSubTask">Parent Task</label>
        <select id="mSubTask" class="form-select">${taskOptions || '<option value="">No Tasks</option>'}</select>
      </div>
      <div class="form-row">
        <div class="form-group flex-1">
          <label for="mSubStatus">Status</label>
          <select id="mSubStatus" class="form-select">
            ${["to-do", "on-going", "review", "deploy", "completed", "on-hold"].map(s =>
              `<option value="${s}" ${(record?.status || "to-do") === s ? "selected" : ""}>${s}</option>`
            ).join("")}
          </select>
        </div>
        <div class="form-group flex-1">
          <label for="mSubPriority">Priority</label>
          <select id="mSubPriority" class="form-select">
            ${["Low", "Medium", "High"].map(p =>
              `<option value="${p}" ${(record?.priority || "Medium") === p ? "selected" : ""}>${p}</option>`
            ).join("")}
          </select>
        </div>
      </div>
    `;
  }
}

async function handleManageFormSubmit(e) {
  e.preventDefault();
  const entity = manageState.activeEntity;
  const isEdit = manageState.editingId !== null;
  const singular = entity.slice(0, -1); // employee, project, task, subtask
  const action = `${isEdit ? "update" : "create"}_${singular}`;

  let data = {};
  let ghExtra = null;
  if (entity === "employees") {
    const githubUsername = document.getElementById("mEmpGithub")?.value.trim() || null;
    data = {
      name: document.getElementById("mEmpName").value.trim(),
      role: document.getElementById("mEmpRole").value.trim() || null,
      phone: document.getElementById("mEmpPhone").value.trim() || null,
      email: document.getElementById("mEmpEmail").value.trim() || null,
      github_username: githubUsername
    };
    ghExtra = { type: "employee", payload: { github_username: githubUsername || "" } };
  } else if (entity === "projects") {
    const rawRepo = document.getElementById("mProjGithubRepo")?.value.trim() || "";
    const normalizedRepo = window.TeamPulseGitHub ? window.TeamPulseGitHub.normalizeGitHubRepo(rawRepo) : rawRepo;
    if (rawRepo && !normalizedRepo) {
      showToast("⚠️ GitHub Repo must be in owner/repo or GitHub URL format.");
      return;
    }
    const githubBranch = document.getElementById("mProjGithubBranch")?.value.trim() || null;
    data = {
      name: document.getElementById("mProjName").value.trim(),
      key: document.getElementById("mProjKey").value.trim() || undefined,
      status: document.getElementById("mProjStatus").value,
      deadline: document.getElementById("mProjDeadline").value || null,
      description: document.getElementById("mProjDesc").value.trim() || null,
      github_repo: normalizedRepo || null,
      github_branch: githubBranch
    };
    ghExtra = { type: "project", payload: { github_repo: normalizedRepo || "", github_branch: githubBranch || "" } };
  } else if (entity === "tasks") {
    data = {
      title: document.getElementById("mTaskTitle").value.trim(),
      project_id: document.getElementById("mTaskProject").value || null,
      assignee: document.getElementById("mTaskAssignee").value || null,
      status: document.getElementById("mTaskStatus").value,
      priority: document.getElementById("mTaskPriority").value
    };
  } else if (entity === "subtasks") {
    data = {
      title: document.getElementById("mSubTitle").value.trim(),
      task_id: document.getElementById("mSubTask").value || null,
      status: document.getElementById("mSubStatus").value,
      priority: document.getElementById("mSubPriority").value
    };
  }

  try {
    try {
      await executeCrudAction({ action, id: manageState.editingId, data });
    } catch (crudErr) {
      // Graceful fallback if Supabase schema doesn't yet include github_* columns
      if (/github_/i.test(crudErr.message || "")) {
        const cleanData = { ...data };
        delete cleanData.github_username;
        delete cleanData.github_repo;
        delete cleanData.github_branch;
        await executeCrudAction({ action, id: manageState.editingId, data: cleanData });
      } else {
        throw crudErr;
      }
    }

    // Persist local GitHub mapping overrides as fallback and merge onto appState
    if (ghExtra && ghExtra.type === "employee") {
      const savedEmp = appState.employees.find(emp => emp.name === data.name);
      if (savedEmp) {
        appState.githubEmployeeOverrides[String(savedEmp.id)] = ghExtra.payload;
        chrome.storage.local.set({ githubEmployeeOverrides: appState.githubEmployeeOverrides });
        appState.employees = mergeEmployeeGitHubOverrides(appState.employees);
      }
    } else if (ghExtra && ghExtra.type === "project") {
      const savedProj = appState.projects.find(p => p.name === data.name);
      if (savedProj) {
        appState.githubProjectOverrides[String(savedProj.id)] = ghExtra.payload;
        chrome.storage.local.set({ githubProjectOverrides: appState.githubProjectOverrides });
        appState.projects = mergeProjectGitHubOverrides(appState.projects);

        // Sync selected team members in project_members
        const membersBox = document.getElementById("mProjMembers");
        if (membersBox) {
          const selectedIds = new Set(
            Array.from(membersBox.querySelectorAll('input[type="checkbox"]:checked')).map(cb => String(cb.value))
          );
          const existingIds = new Set(
            appState.projectMembers
              .filter(pm => String(pm.project_id) === String(savedProj.id))
              .map(pm => String(pm.employee_id))
          );
          for (const empId of selectedIds) {
            if (!existingIds.has(empId)) {
              await executeCrudAction({ action: "assign_project_member", data: { project_id: savedProj.id, employee_id: empId } });
            }
          }
          for (const empId of existingIds) {
            if (!selectedIds.has(empId)) {
              await executeCrudAction({ action: "remove_project_member", data: { project_id: savedProj.id, employee_id: empId } });
            }
          }
        }
      }
    }

    manageState.editingId = null;
    renderManageForm();
    renderManageList();
    showToast(`✅ ${singular.charAt(0).toUpperCase() + singular.slice(1)} ${isEdit ? "updated" : "created"}!`);
  } catch (err) {
    showToast(`⚠️ ${err.message}`);
  }
}

function updateManageProjectFilter() {
  const projFilter = document.getElementById("manageProjectFilter");
  if (!projFilter) return;

  const showFilter = manageState.activeEntity === "tasks" || manageState.activeEntity === "subtasks";
  projFilter.classList.toggle("hidden", !showFilter);

  const prev = projFilter.value || "all";
  projFilter.innerHTML = `<option value="all">All Projects</option>` +
    appState.projects.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("");
  projFilter.value = appState.projects.some(p => String(p.id) === String(prev)) ? prev : "all";
}

function renderManageList() {
  const container = document.getElementById("manageEntityList");
  if (!container) return;

  const entity = manageState.activeEntity;
  updateManageProjectFilter();

  const search = (document.getElementById("manageSearchInput")?.value || "").toLowerCase();
  const projectFilterVal = document.getElementById("manageProjectFilter")?.value || "all";
  const list = appState[entity] || [];

  const filtered = list.filter(item => {
    if (projectFilterVal !== "all") {
      if (entity === "tasks" && String(item.project_id) !== String(projectFilterVal)) {
        return false;
      }
      if (entity === "subtasks") {
        const parentTask = appState.tasks.find(t => Number(t.id) === Number(item.task_id));
        if (!parentTask || String(parentTask.project_id) !== String(projectFilterVal)) {
          return false;
        }
      }
    }
    if (!search) return true;
    return JSON.stringify(item).toLowerCase().includes(search);
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div style="text-align:center; padding:18px; color:var(--text-muted); font-size:12px;">No ${entity} found.</div>`;
    return;
  }

  const taskStatuses = ["to-do", "on-going", "review", "deploy", "completed", "on-hold"];

  container.innerHTML = filtered.map(item => {
    let title = "";
    let meta = "";
    let statusSelectHtml = "";

    if (entity === "employees") {
      title = item.name;
      meta = [item.role, item.github_username ? `@${item.github_username}` : "", item.email, item.phone].filter(Boolean).map(escapeHtml).join(" • ");
    } else if (entity === "projects") {
      title = `${item.name} ${item.key ? `[${item.key}]` : ""}`;
      const memberNames = appState.projectMembers
        .filter(pm => String(pm.project_id) === String(item.id))
        .map(pm => appState.employees.find(e => String(e.id) === String(pm.employee_id))?.name)
        .filter(Boolean);
      meta = [item.status || "Planning", item.github_repo ? `🐙 ${item.github_repo}` : "", memberNames.length ? `👥 ${memberNames.join(", ")}` : "", item.deadline ? `Due ${item.deadline}` : ""].filter(Boolean).map(escapeHtml).join(" • ");
    } else if (entity === "tasks") {
      const proj = appState.projects.find(p => Number(p.id) === Number(item.project_id));
      title = item.title;
      meta = [proj ? proj.name : "", item.priority || "Medium", item.assignee || ""].filter(Boolean).map(escapeHtml).join(" • ");
      statusSelectHtml = `
        <select class="manage-status-select" data-id="${item.id}" title="Update Status">
          ${taskStatuses.map(s => `<option value="${s}" ${(item.status || "to-do") === s ? "selected" : ""}>${s}</option>`).join("")}
        </select>
      `;
    } else if (entity === "subtasks") {
      const parent = appState.tasks.find(t => Number(t.id) === Number(item.task_id));
      title = item.title;
      meta = [parent ? `Task: ${parent.title}` : "", item.priority || "Medium"].filter(Boolean).map(escapeHtml).join(" • ");
      statusSelectHtml = `
        <select class="manage-status-select" data-id="${item.id}" title="Update Status">
          ${taskStatuses.map(s => `<option value="${s}" ${(item.status || "to-do") === s ? "selected" : ""}>${s}</option>`).join("")}
        </select>
      `;
    }

    return `
      <div class="manage-item" data-id="${item.id}">
        <div class="manage-item-info">
          <div class="manage-item-title">${escapeHtml(title)}</div>
          ${meta ? `<div class="manage-item-meta">${meta}</div>` : ""}
        </div>
        <div class="manage-item-actions">
          ${statusSelectHtml}
          <button type="button" class="btn-icon-sm btn-manage-edit" data-id="${item.id}" title="Edit">✏️</button>
          <button type="button" class="btn-icon-sm danger btn-manage-delete" data-id="${item.id}" title="Delete">🗑️</button>
        </div>
      </div>
    `;
  }).join("");

  container.querySelectorAll(".manage-status-select").forEach(sel => {
    sel.addEventListener("change", async () => {
      const id = Number(sel.dataset.id);
      const newStatus = sel.value;
      const singular = entity.slice(0, -1);
      sel.disabled = true;
      try {
        await executeCrudAction({ action: `update_${singular}`, id, data: { status: newStatus } });
        showToast(`✅ Status updated to ${newStatus}`);
      } catch (err) {
        showToast(`⚠️ ${err.message}`);
        renderManageList();
      } finally {
        sel.disabled = false;
      }
    });
  });

  container.querySelectorAll(".btn-manage-edit").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.id);
      const record = (appState[entity] || []).find(r => Number(r.id) === id);
      if (record) {
        manageState.editingId = id;
        renderManageForm(record);
      }
    });
  });

  container.querySelectorAll(".btn-manage-delete").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.dataset.id);
      const singular = entity.slice(0, -1);
      if (!confirm(`Delete this ${singular}?`)) return;
      try {
        await executeCrudAction({ action: `delete_${singular}`, id });
        if (manageState.editingId === id) {
          manageState.editingId = null;
          renderManageForm();
        }
        renderManageList();
        showToast(`🗑️ ${singular.charAt(0).toUpperCase() + singular.slice(1)} deleted.`);
      } catch (err) {
        showToast(`⚠️ ${err.message}`);
      }
    });
  });
}

// -------------------------------------------------------------
// 11. HISTORY VIEW & SETTINGS
// -------------------------------------------------------------
function initHistoryView() {
  const searchInput = document.getElementById("searchHistory");
  const exportCsvBtn = document.getElementById("btnExportCSV");

  if (searchInput) searchInput.addEventListener("input", renderHistoryList);
  if (exportCsvBtn) exportCsvBtn.addEventListener("click", () => exportFilteredCsv(appState.updates));

  renderHistoryList();
}

function renderHistoryList() {
  const container = document.getElementById("historyList");
  const countEl = document.getElementById("historyFilteredCount");
  const searchVal = (document.getElementById("searchHistory")?.value || "").toLowerCase();

  if (!container) return;

  const filtered = appState.updates.filter(item => {
    if (!searchVal) return true;
    return (
      item.member?.toLowerCase().includes(searchVal) ||
      item.project?.toLowerCase().includes(searchVal) ||
      item.tasks?.toLowerCase().includes(searchVal) ||
      item.status?.toLowerCase().includes(searchVal) ||
      item.blockers?.toLowerCase().includes(searchVal)
    );
  });

  if (countEl) countEl.textContent = `${filtered.length} update(s)`;

  if (filtered.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 24px 10px; color: var(--text-muted);">
        <p>No team updates recorded yet.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered.map(item => {
    const formattedDate = new Date(item.timestamp || item.date).toLocaleString([], {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
    });

    return `
      <div class="history-item" data-id="${item.id}">
        <div class="item-header">
          <div class="item-member">
            <span>👤 ${escapeHtml(item.member)}</span>
            <span class="item-project-tag">${escapeHtml(item.project)}</span>
          </div>
          <span class="badge-status ${escapeHtml(item.status.replace(/\s+/g, '_'))}">${escapeHtml(item.status)}</span>
        </div>
        <div class="item-tasks">${escapeHtml(item.tasks)}</div>
        ${item.blockers ? `<div class="item-blocker">⚠️ <strong>Blocker:</strong> ${escapeHtml(item.blockers)}</div>` : ''}
        <div class="item-footer">
          <span>🕒 ${formattedDate}</span>
          <button class="btn-delete-item" data-id="${item.id}" title="Delete Update">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
          </button>
        </div>
      </div>
    `;
  }).join("");

  container.querySelectorAll(".btn-delete-item").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.id;
      appState.updates = appState.updates.filter(u => u.id !== id);
      saveUpdates();
      showToast("Update deleted.");
    });
  });
}

function initSettings() {
  const selectInterval = document.getElementById("settingInterval");
  const toggleNotifications = document.getElementById("toggleNotifications");
  const btnSaveAlarm = document.getElementById("btnSaveAlarmSettings");
  const btnTurnOffReminder = document.getElementById("btnTurnOffReminder");
  const selectAiProvider = document.getElementById("settingAiProvider");
  const apiKeyGroup = document.getElementById("apiKeyGroup");
  const inputApiKey = document.getElementById("settingApiKey");
  const btnSaveAi = document.getElementById("btnSaveAiSettings");
  const btnClearData = document.getElementById("btnClearData");
  const btnTestSound = document.getElementById("btnTestSound");
  const inputGithubToken = document.getElementById("settingGithubToken");
  const btnSaveGithub = document.getElementById("btnSaveGithubSettings");
  const githubTokenStatus = document.getElementById("githubTokenStatus");

  if (inputGithubToken) inputGithubToken.value = appState.githubToken || "";
  if (githubTokenStatus && appState.githubToken) {
    githubTokenStatus.textContent = appState.githubUsernameSelf ? `🟢 Connected as @${appState.githubUsernameSelf}` : "🟢 Token saved locally";
  }

  if (btnSaveGithub) {
    btnSaveGithub.addEventListener("click", async () => {
      const token = inputGithubToken?.value.trim() || "";
      if (!token) {
        appState.githubToken = "";
        appState.githubUsernameSelf = "";
        chrome.storage.local.set({ githubToken: "", githubUsernameSelf: "" }, () => {
          if (githubTokenStatus) githubTokenStatus.textContent = "Cleared.";
          showToast("GitHub token cleared.");
        });
        return;
      }

      if (githubTokenStatus) githubTokenStatus.textContent = "Verifying...";
      try {
        const res = await window.TeamPulseGitHub.validateGitHubConnection(token);
        if (!res.ok) {
          if (githubTokenStatus) githubTokenStatus.textContent = `🔴 ${res.message}`;
          showToast(`⚠️ ${res.message}`);
          return;
        }
        appState.githubToken = token;
        appState.githubUsernameSelf = res.login || "";
        chrome.storage.local.set({ githubToken: token, githubUsernameSelf: appState.githubUsernameSelf }, () => {
          if (githubTokenStatus) githubTokenStatus.textContent = `🟢 Connected as @${appState.githubUsernameSelf}`;
          showToast(`🐙 GitHub connected as @${appState.githubUsernameSelf}!`);
        });
      } catch (err) {
        if (githubTokenStatus) githubTokenStatus.textContent = `🔴 ${err.message}`;
        showToast(`⚠️ GitHub check failed: ${err.message}`);
      }
    });
  }

  // Daily Summary Schedule (Time & Days)
  const toggleDailySummary = document.getElementById("toggleDailySummary");
  const btnDailySummaryOn = document.getElementById("btnDailySummaryOn");
  const btnDailySummaryOff = document.getElementById("btnDailySummaryOff");
  const inputDailyTime = document.getElementById("settingDailySummaryTime");
  const daysContainer = document.getElementById("dailySummaryDays");
  const btnSaveDailySummary = document.getElementById("btnSaveDailySummary");
  const btnTestDailySummary = document.getElementById("btnTestDailySummary");

  function setDailySummaryToggleState(enabled) {
    const isOn = Boolean(enabled);
    if (toggleDailySummary) {
      toggleDailySummary.dataset.enabled = isOn ? "true" : "false";
    }
    if (btnDailySummaryOn) {
      btnDailySummaryOn.classList.toggle("active-on", isOn);
      btnDailySummaryOn.setAttribute("aria-pressed", isOn ? "true" : "false");
    }
    if (btnDailySummaryOff) {
      btnDailySummaryOff.classList.toggle("active-off", !isOn);
      btnDailySummaryOff.setAttribute("aria-pressed", !isOn ? "true" : "false");
    }
  }

  function saveDailySummarySchedule(enabled) {
    const time = inputDailyTime?.value || "19:30";
    const days = daysContainer
      ? Array.from(daysContainer.querySelectorAll('input[type="checkbox"]:checked')).map((cb) => Number(cb.value))
      : [1, 2, 3, 4, 5];

    chrome.storage.local.get(["dailySummarySchedule"], (data) => {
      const prev = data.dailySummarySchedule || {};
      // Clear lastTriggeredDate if time changed so user can test/trigger at new time today
      const lastTriggeredDate = prev.time === time ? (prev.lastTriggeredDate || "") : "";
      const schedule = { enabled: Boolean(enabled), time, days, lastTriggeredDate };
      chrome.runtime.sendMessage({ type: "UPDATE_DAILY_SUMMARY_SCHEDULE", schedule }, () => {
        showToast(schedule.enabled ? `📅 Daily Summary ON (${time})` : "📅 Daily Summary turned OFF.");
      });
    });
  }

  chrome.storage.local.get(["dailySummarySchedule"], (data) => {
    const sched = data.dailySummarySchedule || { enabled: false, time: "19:30", days: [1, 2, 3, 4, 5], lastTriggeredDate: "" };
    setDailySummaryToggleState(sched.enabled);
    if (inputDailyTime && sched.time) inputDailyTime.value = sched.time;
    if (daysContainer && Array.isArray(sched.days)) {
      daysContainer.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.checked = sched.days.includes(Number(cb.value));
      });
    }
  });

  if (btnDailySummaryOn) {
    btnDailySummaryOn.addEventListener("click", () => {
      setDailySummaryToggleState(true);
      saveDailySummarySchedule(true);
    });
  }

  if (btnDailySummaryOff) {
    btnDailySummaryOff.addEventListener("click", () => {
      setDailySummaryToggleState(false);
      saveDailySummarySchedule(false);
    });
  }

  if (btnSaveDailySummary) {
    btnSaveDailySummary.addEventListener("click", () => {
      const enabled = toggleDailySummary?.dataset.enabled === "true";
      saveDailySummarySchedule(enabled);
    });
  }

  if (btnTestDailySummary) {
    btnTestDailySummary.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "TEST_DAILY_SUMMARY_POPUP" });
    });
  }

  if (btnTestSound) {
    btnTestSound.addEventListener("click", () => {
      playChimeSound();
      showToast("🔊 Playing notification chime sound...");
    });
  }

  if (selectInterval) selectInterval.value = String(appState.reminderInterval);
  if (toggleNotifications) toggleNotifications.checked = appState.notificationsEnabled;
  if (selectAiProvider) selectAiProvider.value = appState.aiProvider;
  if (inputApiKey) inputApiKey.value = appState.apiKey;

  if (selectAiProvider && apiKeyGroup) {
    if (appState.aiProvider !== "local") apiKeyGroup.classList.remove("hidden");
    selectAiProvider.addEventListener("change", (e) => {
      if (e.target.value === "local") apiKeyGroup.classList.add("hidden");
      else apiKeyGroup.classList.remove("hidden");
    });
  }

  if (btnSaveAlarm) {
    btnSaveAlarm.addEventListener("click", () => {
      const minutes = parseInt(selectInterval.value, 10);
      const notifs = toggleNotifications.checked;
      appState.reminderInterval = isNaN(minutes) ? 60 : minutes;
      appState.notificationsEnabled = notifs;

      chrome.storage.local.set({ reminderInterval: appState.reminderInterval, notificationsEnabled: notifs }, () => {
        chrome.runtime.sendMessage({ type: "UPDATE_INTERVAL", minutes: appState.reminderInterval }, () => {
          showToast(appState.reminderInterval <= 0
            ? "🔕 Hourly reminders turned off."
            : `Alarm set to every ${appState.reminderInterval} min(s)!`);
          initAlarmStatus();
        });
      });
    });
  }

  if (btnTurnOffReminder) {
    btnTurnOffReminder.addEventListener("click", () => {
      if (selectInterval) selectInterval.value = "0";
      appState.reminderInterval = 0;

      chrome.storage.local.set({ reminderInterval: 0 }, () => {
        chrome.runtime.sendMessage({ type: "UPDATE_INTERVAL", minutes: 0 }, () => {
          showToast("🔕 Hourly reminders turned off.");
          initAlarmStatus();
        });
      });
    });
  }

  const inputBackendUrl = document.getElementById("settingBackendUrl");
  if (inputBackendUrl) inputBackendUrl.value = appState.backendUrl || "http://localhost:5000";

  if (btnSaveAi) {
    btnSaveAi.addEventListener("click", () => {
      appState.aiProvider = selectAiProvider.value;
      appState.apiKey = inputApiKey.value.trim();
      if (inputBackendUrl) {
        appState.backendUrl = (inputBackendUrl.value.trim() || "http://localhost:5000").replace(/\/+$/, "");
      }
      chrome.storage.local.set({
        aiProvider: appState.aiProvider,
        apiKey: appState.apiKey,
        backendUrl: appState.backendUrl
      }, () => {
        showToast("AI Agent preferences saved!");
      });
    });
  }

  if (btnClearData) {
    btnClearData.addEventListener("click", () => {
      if (confirm("Clear all team updates?")) {
        appState.updates = [];
        saveUpdates();
        showToast("All data cleared.");
      }
    });
  }
}

function saveUpdates() {
  chrome.storage.local.set({ teamUpdates: appState.updates }, () => {
    updateProjectDropdowns();
    updateHistoryCount();
    renderHistoryList();
  });
}

function updateHistoryCount() {
  const countEl = document.getElementById("historyCount");
  if (countEl) countEl.textContent = appState.updates.length;
}

function exportFilteredCsv(items) {
  if (!items || items.length === 0) {
    showToast("No records to export.");
    return;
  }
  const headers = ["Timestamp", "Member", "Project", "Status", "Tasks", "Blockers"];
  const rows = items.map(i => [
    `"${i.timestamp || i.date}"`,
    `"${(i.member || '').replace(/"/g, '""')}"`,
    `"${(i.project || '').replace(/"/g, '""')}"`,
    `"${(i.status || '').replace(/"/g, '""')}"`,
    `"${(i.tasks || '').replace(/"/g, '""')}"`,
    `"${(i.blockers || '').replace(/"/g, '""')}"`
  ]);
  const csvContent = [headers.join(","), ...rows.map(r => r.join(","))].join("\n");
  downloadFile(`teampulse_updates_${new Date().toISOString().slice(0, 10)}.csv`, csvContent, "text/csv");
  showToast("CSV downloaded!");
}

function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function showToast(msg) {
  const toast = document.getElementById("toastMessage");
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.remove("hidden");
  setTimeout(() => toast.classList.add("hidden"), 2600);
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatInlineMarkdown(escapedLine) {
  let out = escapedLine
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  // Markdown links [label](https://...)
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    const cleanUrl = url.replace(/&amp;/g, "&");
    return `<a href="${cleanUrl}" target="_blank" rel="noopener noreferrer" style="color:#0284c7;text-decoration:underline;word-break:break-all;">${label}</a>`;
  });

  // Bare http(s):// URLs not already inside an anchor tag
  out = out.replace(/(^|[\s(>:])(https?:\/\/[^\s<>"')]+)/g, (_m, prefix, rawUrl) => {
    const trailing = rawUrl.match(/[.,;!?]+$/)?.[0] || "";
    const urlPart = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    const cleanHref = urlPart.replace(/&amp;/g, "&");
    return `${prefix}<a href="${cleanHref}" target="_blank" rel="noopener noreferrer" style="color:#0284c7;text-decoration:underline;word-break:break-all;">${urlPart}</a>${trailing}`;
  });

  return out;
}

function formatMarkdownToHtml(md) {
  if (!md) return "";
  const lines = String(md).replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inList = false;
  let i = 0;

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    // Markdown table detection: header line with pipes followed by separator line |---|---|
    if (
      trimmed.startsWith("|") &&
      trimmed.endsWith("|") &&
      i + 1 < lines.length &&
      /^\|\s*[-:| ]+\|$/.test(lines[i + 1].trim())
    ) {
      closeList();
      const parseCells = (row) =>
        row.trim().slice(1, -1).split("|").map(c => formatInlineMarkdown(escapeHtml(c.trim())));
      const headers = parseCells(trimmed);
      i += 2; // skip header + separator
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|") && lines[i].trim().endsWith("|")) {
        rows.push(parseCells(lines[i].trim()));
        i++;
      }
      out.push(`<table><thead><tr>${headers.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      closeList();
      const tag = headingMatch[1].length <= 2 ? "h3" : "h4";
      out.push(`<${tag}>${formatInlineMarkdown(escapeHtml(headingMatch[2]))}</${tag}>`);
      i++;
      continue;
    }

    // Bullet list items
    const listMatch = trimmed.match(/^[-*]\s+(.*)$/);
    if (listMatch) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${formatInlineMarkdown(escapeHtml(listMatch[1]))}</li>`);
      i++;
      continue;
    }

    closeList();
    if (trimmed === "") {
      out.push("<br>");
    } else {
      out.push(`<p>${formatInlineMarkdown(escapeHtml(trimmed))}</p>`);
    }
    i++;
  }

  closeList();
  return out.join("");
}

function formatPlainTextForManager(md) {
  if (!md) return "";
  const lines = String(md).replace(/\r\n/g, "\n").split("\n");
  const out = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      out.push("");
      continue;
    }
    // Skip markdown table separator rows |---|---|
    if (/^\|\s*[-:| ]+\|$/.test(trimmed)) continue;

    // Convert markdown table rows into clean bullet lines
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      const cells = trimmed.slice(1, -1).split("|").map(c => c.trim()).filter(Boolean);
      // Skip header row if next line is separator
      if (i + 1 < lines.length && /^\|\s*[-:| ]+\|$/.test(lines[i + 1].trim())) continue;
      out.push(`• ${cells.join(" | ")}`);
      continue;
    }

    // Clean markdown headings and bold markers for WhatsApp/Slack/Email
    const cleaned = trimmed
      .replace(/^#{1,4}\s+/, "")
      .replace(/\*\*(.*?)\*\*/g, "*$1*")
      .replace(/`([^`]+)`/g, "$1");
    out.push(cleaned);
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Notification Chime Sound (Web Audio API)
function playChimeSound() {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const notes = [587.33, 880.00, 1174.66]; // D5 -> A5 -> D6
    const startTime = audioCtx.currentTime;

    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, startTime + idx * 0.14);

      const noteStart = startTime + idx * 0.14;
      gain.gain.setValueAtTime(0.001, noteStart);
      gain.gain.exponentialRampToValueAtTime(0.35, noteStart + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, noteStart + 0.45);

      osc.connect(gain);
      gain.connect(audioCtx.destination);

      osc.start(noteStart);
      osc.stop(noteStart + 0.5);
    });
  } catch (e) {
    console.warn("AudioContext error:", e);
  }
}


// -------------------------------------------------------------
// 11. KNOWLEDGE BASE (VECTOR DB) & AI CHAT DRAG-AND-DROP
// -------------------------------------------------------------
function getKbApiBase() {
  return (appState.backendUrl || "http://localhost:5000").replace(/\/+$/, "");
}

function getKbAuthHeaders(extra = {}) {
  const headers = { ...extra };
  if (appState.session?.access_token) {
    headers["Authorization"] = `Bearer ${appState.session.access_token}`;
  }
  return headers;
}

async function fetchKnowledgeBaseContext(userQuery) {
  if (!userQuery || !userQuery.trim()) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(`${getKbApiBase()}/api/kb/search`, {
      method: "POST",
      headers: getKbAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        query: userQuery,
        top_k: 6,
        owner_id: appState.session?.user?.id || null,
        access_token: appState.session?.access_token || null
      }),
      signal: controller.signal
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.matches) ? data.matches : [];
  } catch (_) {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function buildKnowledgeBaseContextForLLM(kbMatches = [], attachedFile = null) {
  const sections = [];

  if (attachedFile && attachedFile.extractedText) {
    sections.push(
      `\n\n--- DIRECTLY UPLOADED FILE IN THIS MESSAGE ---\n` +
      `Filename: ${attachedFile.filename} (${attachedFile.sourceType || "file"})\n` +
      `AI Summary: ${attachedFile.summary || "N/A"}\n` +
      `Saved to Knowledge Base: ${attachedFile.savedToDb ? "Yes" : "No"}\n` +
      `Extracted Content:\n${attachedFile.extractedText}`
    );
  }

  if (Array.isArray(kbMatches) && kbMatches.length > 0) {
    const chunksText = kbMatches.map((m, idx) => {
      const sim = typeof m.similarity === "number" ? ` (Relevance: ${Math.round(m.similarity * 100)}%)` : "";
      return `[KB #${idx + 1}] Source: "${m.document_title || m.source_name || "Document"}" [${m.source_type || "text"}]${sim}\n${m.content}`;
    }).join("\n\n");
    sections.push(
      `\n\n--- KNOWLEDGE BASE VECTOR SEARCH RESULTS ---\n` +
      `Use these relevant excerpts from the user's saved Knowledge Base (PDFs, Excel, text, scraped websites) alongside the Workspace Context when answering:\n\n${chunksText}`
    );
  }

  return sections.join("");
}

function clearChatAttachment() {
  appState.pendingChatAttachment = null;
  const bar = document.getElementById("chatAttachmentBar");
  if (bar) bar.classList.add("hidden");
  const fileInput = document.getElementById("chatFileInput");
  if (fileInput) fileInput.value = "";
}

async function processChatAttachmentFile(file) {
  if (!file) return;
  const bar = document.getElementById("chatAttachmentBar");
  const badge = document.getElementById("chatAttachmentBadge");
  const nameEl = document.getElementById("chatAttachmentName");
  const statusEl = document.getElementById("chatAttachmentStatus");
  const saveToggle = document.getElementById("chkSaveChatFileToKb");

  const ext = (file.name.split(".").pop() || "file").toLowerCase();
  const shouldSave = saveToggle ? saveToggle.checked : true;

  if (bar) bar.classList.remove("hidden");
  if (badge) {
    badge.textContent = ext.toUpperCase();
    badge.className = `kb-type-badge ${ext === "xlsx" || ext === "xlsm" ? "excel" : ext}`;
  }
  if (nameEl) nameEl.textContent = file.name;
  if (statusEl) statusEl.textContent = "Analyzing...";

  try {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("title", file.name);
    formData.append("save_to_db", shouldSave ? "true" : "false");
    if (appState.session?.user?.id) formData.append("owner_id", appState.session.user.id);
    if (appState.session?.access_token) formData.append("access_token", appState.session.access_token);

    const res = await fetch(`${getKbApiBase()}/api/kb/ingest-file`, {
      method: "POST",
      headers: getKbAuthHeaders(),
      body: formData
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `HTTP ${res.status}`);
    }

    const data = await res.json();
    appState.pendingChatAttachment = {
      filename: file.name,
      sourceType: data.document?.source_type || ext,
      summary: data.summary || "",
      extractedText: data.extracted_text || "",
      savedToDb: Boolean(data.saved_to_db)
    };

    if (statusEl) {
      statusEl.textContent = data.saved_to_db
        ? `Saved (${data.chunk_count} chunks)`
        : "Ready for AI";
    }
    if (data.saved_to_db) {
      loadKnowledgeDocuments();
    }
    showToast(`📄 "${file.name}" ready for AI${data.saved_to_db ? " & saved to Knowledge Base" : ""}!`);
  } catch (err) {
    // Fallback for plain-text files when Python server is offline
    if (/\.(txt|md|csv|tsv|json|log|html|htm)$/i.test(file.name)) {
      const rawText = await file.text();
      appState.pendingChatAttachment = {
        filename: file.name,
        sourceType: ext,
        summary: rawText.slice(0, 220),
        extractedText: rawText.slice(0, 12000),
        savedToDb: false
      };
      if (statusEl) statusEl.textContent = "Ready (Local)";
      showToast(`📄 "${file.name}" loaded locally (KB server offline).`);
    } else {
      clearChatAttachment();
      showToast(`⚠️ Could not process "${file.name}": ${err.message}. Make sure KB server is running.`);
    }
  }
}

function initChatDragAndDrop() {
  const chatTab = document.getElementById("tab-chat");
  const overlay = document.getElementById("chatDropOverlay");
  const btnAttach = document.getElementById("btnAttachChatFile");
  const fileInput = document.getElementById("chatFileInput");
  const btnRemove = document.getElementById("btnRemoveChatAttachment");

  if (!chatTab) return;

  let dragDepth = 0;

  chatTab.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepth++;
    overlay?.classList.remove("hidden");
  });

  chatTab.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });

  chatTab.addEventListener("dragleave", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay?.classList.add("hidden");
  });

  chatTab.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay?.classList.add("hidden");
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      await processChatAttachmentFile(file);
      document.getElementById("chatInput")?.focus();
    }
  });

  if (btnAttach && fileInput) {
    btnAttach.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (file) await processChatAttachmentFile(file);
    });
  }

  if (btnRemove) {
    btnRemove.addEventListener("click", () => clearChatAttachment());
  }
}

function setKbStatus(text, mode = "ready") {
  const pill = document.getElementById("kbStatusBadge");
  if (!pill) return;
  pill.textContent = text;
  pill.className = "kb-status-pill" + (mode !== "ready" ? ` ${mode}` : "");
}

function renderKnowledgeDocuments(filterText = "") {
  const listEl = document.getElementById("kbDocsList");
  const countEl = document.getElementById("kbDocsCount");
  if (!listEl) return;

  const q = (filterText || "").trim().toLowerCase();
  const docs = (appState.kbDocs || []).filter((d) => {
    if (!q) return true;
    return (
      (d.title || "").toLowerCase().includes(q) ||
      (d.summary || "").toLowerCase().includes(q) ||
      (d.source_type || "").toLowerCase().includes(q) ||
      (d.source_name || "").toLowerCase().includes(q)
    );
  });

  if (countEl) countEl.textContent = String(appState.kbDocs.length);

  if (docs.length === 0) {
    listEl.innerHTML = `<div class="empty-state">${q ? "No matching documents." : "No knowledge documents yet. Upload a file, paste text, or scrape a URL above!"}</div>`;
    return;
  }

  listEl.innerHTML = docs.map((doc) => {
    const type = (doc.source_type || "text").toLowerCase();
    const dateStr = doc.created_at ? new Date(doc.created_at).toLocaleDateString() : "";
    return `
      <div class="kb-doc-item" data-doc-id="${escapeHtml(String(doc.id))}">
        <div class="kb-doc-top">
          <div class="kb-doc-title-wrap">
            <span class="kb-type-badge ${escapeHtml(type)}">${escapeHtml(type)}</span>
            <span class="kb-doc-title" title="${escapeHtml(doc.source_name || doc.title)}">${escapeHtml(doc.title)}</span>
          </div>
          <button type="button" class="kb-doc-delete" data-delete-kb="${escapeHtml(String(doc.id))}" title="Delete from Knowledge Base">🗑️</button>
        </div>
        ${doc.summary ? `<div class="kb-doc-summary">${escapeHtml(doc.summary)}</div>` : ""}
        <div class="kb-doc-meta">
          <span>${doc.chunk_count || 0} vector chunks</span>
          <span>${escapeHtml(dateStr)}</span>
        </div>
      </div>
    `;
  }).join("");

  listEl.querySelectorAll("[data-delete-kb]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const docId = btn.getAttribute("data-delete-kb");
      if (!docId) return;
      try {
        const res = await fetch(`${getKbApiBase()}/api/kb/documents/${encodeURIComponent(docId)}`, {
          method: "DELETE",
          headers: getKbAuthHeaders()
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        appState.kbDocs = appState.kbDocs.filter((d) => String(d.id) !== String(docId));
        renderKnowledgeDocuments(document.getElementById("kbSearchInput")?.value || "");
        showToast("🗑️ Removed from Knowledge Base.");
      } catch (err) {
        showToast(`⚠️ Delete failed: ${err.message}`);
      }
    });
  });
}

async function loadKnowledgeDocuments() {
  try {
    const ownerParam = appState.session?.user?.id
      ? `?owner_id=${encodeURIComponent(appState.session.user.id)}`
      : "";
    const res = await fetch(`${getKbApiBase()}/api/kb/documents${ownerParam}`, {
      headers: getKbAuthHeaders()
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    appState.kbDocs = Array.isArray(data.documents) ? data.documents : [];
    renderKnowledgeDocuments(document.getElementById("kbSearchInput")?.value || "");
    setKbStatus("Connected", "ready");
  } catch (_) {
    setKbStatus("Server Offline", "error");
  }
}

async function uploadFilesToKnowledgeBase(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  setKbStatus(`Indexing ${files.length}...`, "busy");

  let successCount = 0;
  for (const file of files) {
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("title", file.name);
      formData.append("save_to_db", "true");
      if (appState.session?.user?.id) formData.append("owner_id", appState.session.user.id);
      if (appState.session?.access_token) formData.append("access_token", appState.session.access_token);

      const res = await fetch(`${getKbApiBase()}/api/kb/ingest-file`, {
        method: "POST",
        headers: getKbAuthHeaders(),
        body: formData
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${res.status}`);
      }
      successCount++;
    } catch (err) {
      showToast(`⚠️ Failed to index ${file.name}: ${err.message}`);
    }
  }

  if (successCount > 0) {
    showToast(`✅ Indexed ${successCount} file(s) into Vector DB!`);
    await loadKnowledgeDocuments();
  } else {
    setKbStatus("Error", "error");
  }
}

function initKnowledgeBase() {
  const dropZone = document.getElementById("kbDropZone");
  const fileInput = document.getElementById("kbFileInput");
  const btnScrape = document.getElementById("btnScrapeUrl");
  const btnSaveText = document.getElementById("btnSaveKbText");
  const btnRefresh = document.getElementById("btnRefreshKb");
  const searchInput = document.getElementById("kbSearchInput");

  if (dropZone && fileInput) {
    dropZone.addEventListener("click", () => fileInput.click());
    dropZone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener("change", () => {
      if (fileInput.files?.length) uploadFilesToKnowledgeBase(fileInput.files);
      fileInput.value = "";
    });
    dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropZone.classList.add("drag-over");
    });
    dropZone.addEventListener("dragleave", () => {
      dropZone.classList.remove("drag-over");
    });
    dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropZone.classList.remove("drag-over");
      if (e.dataTransfer?.files?.length) {
        uploadFilesToKnowledgeBase(e.dataTransfer.files);
      }
    });
  }

  if (btnScrape) {
    btnScrape.addEventListener("click", async () => {
      const urlInput = document.getElementById("kbUrlInput");
      const titleInput = document.getElementById("kbUrlTitleInput");
      const url = urlInput?.value.trim() || "";
      if (!url) {
        showToast("⚠️ Please enter a website URL.");
        return;
      }
      setKbStatus("Scraping...", "busy");
      btnScrape.disabled = true;
      try {
        const res = await fetch(`${getKbApiBase()}/api/kb/ingest-url`, {
          method: "POST",
          headers: getKbAuthHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            url,
            title: titleInput?.value.trim() || null,
            owner_id: appState.session?.user?.id || null,
            access_token: appState.session?.access_token || null,
            save_to_db: true
          })
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || `HTTP ${res.status}`);
        }
        if (urlInput) urlInput.value = "";
        if (titleInput) titleInput.value = "";
        showToast("🌐 Webpage scraped & saved to Vector DB!");
        await loadKnowledgeDocuments();
      } catch (err) {
        setKbStatus("Error", "error");
        showToast(`⚠️ Web scrape failed: ${err.message}`);
      } finally {
        btnScrape.disabled = false;
      }
    });
  }

  if (btnSaveText) {
    btnSaveText.addEventListener("click", async () => {
      const titleInput = document.getElementById("kbTextTitleInput");
      const contentInput = document.getElementById("kbTextContentInput");
      const title = titleInput?.value.trim() || "Text Note";
      const content = contentInput?.value.trim() || "";
      if (!content) {
        showToast("⚠️ Please enter some text content.");
        return;
      }
      setKbStatus("Saving...", "busy");
      btnSaveText.disabled = true;
      try {
        const res = await fetch(`${getKbApiBase()}/api/kb/ingest-text`, {
          method: "POST",
          headers: getKbAuthHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            title,
            content,
            source_type: "text",
            owner_id: appState.session?.user?.id || null,
            access_token: appState.session?.access_token || null,
            save_to_db: true
          })
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || `HTTP ${res.status}`);
        }
        if (titleInput) titleInput.value = "";
        if (contentInput) contentInput.value = "";
        showToast("📝 Text saved & vectorized in Knowledge Base!");
        await loadKnowledgeDocuments();
      } catch (err) {
        setKbStatus("Error", "error");
        showToast(`⚠️ Save failed: ${err.message}`);
      } finally {
        btnSaveText.disabled = false;
      }
    });
  }

  if (btnRefresh) {
    btnRefresh.addEventListener("click", () => loadKnowledgeDocuments());
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => renderKnowledgeDocuments(searchInput.value));
  }

  loadKnowledgeDocuments();
}
