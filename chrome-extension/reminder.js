// TeamPulse AI - Hourly Check-in: Project-wise Drag & Drop Board + AI Status Agent

const SUPABASE_CONFIG = {
  url: "https://vdefjgkpoyfownsignym.supabase.co",
  key: "sb_publishable_CUBU_jEPAPFCYBhTpX2RYg_F17Qu8z6"
};

const STATUS_COLUMNS = [
  { key: "to-do", label: "📝 To Do" },
  { key: "on-going", label: "🔄 On Going" },
  { key: "review", label: "👀 Review" },
  { key: "deploy", label: "🚀 Deploy" },
  { key: "on-hold", label: "⏸️ On Hold" },
  { key: "completed", label: "✅ Completed", isCompleteCol: true }
];

// State
let members = [];
let projects = [];
let tasks = [];
let projectMembers = [];
let session = null;
let aiConfig = { provider: "local", apiKey: "", aiModel: "openrouter/auto" };

let currentIndex = 0;
let activeMode = "board"; // "board" | "ai"
let updatedLog = []; // { member, project, taskTitle, oldStatus, newStatus, method, time }
let sessionCompletedTaskIds = new Set();
let draggedTaskId = null;

document.addEventListener("DOMContentLoaded", async () => {
  playChimeSound();
  await loadWorkspaceData();
  await refreshFromSupabase();

  initControls();

  if (members.length === 0) {
    renderEmptyMembersState();
  } else {
    initMemberNavChips();
    showMember(0);
  }

  const timeEl = document.getElementById("currentTimeDisplay");
  if (timeEl) {
    timeEl.textContent = `Project-wise Check-in • ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  }
});

// -------------------------------------------------------------
// SOUND
// -------------------------------------------------------------
function playChimeSound() {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const notes = [587.33, 880.00, 1174.66];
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
    const audio = document.getElementById("chimeAudio");
    if (audio) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
    }
  }
}

// -------------------------------------------------------------
// STORAGE & SUPABASE SYNC
// -------------------------------------------------------------
async function loadWorkspaceData() {
  return new Promise((resolve) => {
    chrome.storage.local.get([
      "cachedEmployees",
      "cachedProjects",
      "cachedTasks",
      "cachedProjectMembers",
      "supabaseSession",
      "aiProvider",
      "apiKey",
      "aiModel"
    ], (data) => {
      members = Array.isArray(data.cachedEmployees) ? data.cachedEmployees : [];
      projects = Array.isArray(data.cachedProjects) ? data.cachedProjects : [];
      tasks = Array.isArray(data.cachedTasks) ? data.cachedTasks : [];
      projectMembers = Array.isArray(data.cachedProjectMembers) ? data.cachedProjectMembers : [];
      session = data.supabaseSession || null;
      aiConfig = {
        provider: data.aiProvider || "local",
        apiKey: data.apiKey || "",
        aiModel: data.aiModel || "openrouter/auto"
      };
      updateAuthBadge();
      resolve();
    });
  });
}

function getHeaders(extra = {}) {
  const token = session?.access_token || SUPABASE_CONFIG.key;
  return {
    "apikey": SUPABASE_CONFIG.key,
    "Authorization": `Bearer ${token}`,
    ...extra
  };
}

async function ensureValidSession() {
  if (!session?.access_token) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (session.expires_at && session.expires_at - 60 > nowSec) return session;
  if (!session.refresh_token) return session;
  try {
    const res = await fetch(`${SUPABASE_CONFIG.url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { "apikey": SUPABASE_CONFIG.key, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    });
    if (res.ok) {
      const refreshed = await res.json();
      session = {
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token || session.refresh_token,
        user: refreshed.user || session.user,
        expires_at: refreshed.expires_at || (nowSec + (refreshed.expires_in || 3600))
      };
      chrome.storage.local.set({ supabaseSession: session });
    }
  } catch (e) {
    console.warn("[TeamPulse] Session refresh failed:", e);
  }
  return session;
}

async function refreshFromSupabase() {
  try {
    await ensureValidSession();
    const headers = getHeaders();
    const [empRes, projRes, taskRes, pmRes] = await Promise.all([
      fetch(`${SUPABASE_CONFIG.url}/rest/v1/employees?select=*&order=created_at.desc`, { headers }),
      fetch(`${SUPABASE_CONFIG.url}/rest/v1/projects?select=*&order=created_at.desc`, { headers }),
      fetch(`${SUPABASE_CONFIG.url}/rest/v1/tasks?select=*&order=created_at.desc`, { headers }),
      fetch(`${SUPABASE_CONFIG.url}/rest/v1/project_members?select=*`, { headers })
    ]);
    if (empRes.ok) members = await empRes.json();
    if (projRes.ok) projects = await projRes.json();
    if (taskRes.ok) tasks = await taskRes.json();
    if (pmRes.ok) projectMembers = await pmRes.json();

    chrome.storage.local.set({
      cachedEmployees: members,
      cachedProjects: projects,
      cachedTasks: tasks,
      cachedProjectMembers: projectMembers
    });
  } catch (err) {
    console.warn("[TeamPulse] Reminder live refresh failed, using cache:", err);
  }
}

function updateAuthBadge() {
  const badge = document.getElementById("authBadge");
  if (!badge) return;
  badge.classList.toggle("hidden", Boolean(session?.access_token));
}

// -------------------------------------------------------------
// USER-RELATED PROJECTS & NON-COMPLETED TASKS FILTERING
// -------------------------------------------------------------
function isCompletedStatus(status) {
  const s = String(status || "").trim().toLowerCase();
  return s === "completed" || s === "done";
}

function normalizeTaskStatus(status) {
  const s = String(status || "to-do").trim().toLowerCase();
  if (s === "completed" || s === "done") return "completed";
  if (s === "deploy" || s === "deployed") return "deploy";
  if (s === "on-going" || s === "in progress" || s === "in-progress" || s === "ongoing") return "on-going";
  if (s === "review" || s === "in review") return "review";
  if (s === "on-hold" || s === "blocked" || s === "hold") return "on-hold";
  return "to-do";
}

function matchesMember(value, member) {
  if (!value || !member) return false;
  const v = String(value).trim().toLowerCase();
  const name = String(member.name || "").trim().toLowerCase();
  const email = String(member.email || "").trim().toLowerCase();
  return (name && v === name) || (email && v === email);
}

function getMemberActiveTasks(member) {
  return tasks.filter(t =>
    matchesMember(t.assignee, member) &&
    (!isCompletedStatus(t.status) || sessionCompletedTaskIds.has(Number(t.id)))
  );
}

function getMemberProjectGroups(member) {
  const memberTasks = getMemberActiveTasks(member);
  const memberProjIds = new Set();

  // 1. Projects explicitly assigned via project_members
  projectMembers.forEach(pm => {
    const idMatch = pm.employee_id && Number(pm.employee_id) === Number(member.id);
    if (idMatch || matchesMember(pm.name, member) || matchesMember(pm.email, member)) {
      if (pm.project_id) memberProjIds.add(Number(pm.project_id));
    }
  });

  // 2. Projects where this member has active tasks
  memberTasks.forEach(t => {
    if (t.project_id) memberProjIds.add(Number(t.project_id));
  });

  // 3. Projects where this member is listed as project owner
  projects.forEach(p => {
    if (matchesMember(p.owner, member)) memberProjIds.add(Number(p.id));
  });

  const groups = [];
  projects.forEach(p => {
    if (!memberProjIds.has(Number(p.id))) return;
    const projTasks = memberTasks.filter(t => Number(t.project_id) === Number(p.id));
    // Only show project if it has active (non-completed) tasks OR the user is a member of it
    if (projTasks.length > 0 || memberProjIds.has(Number(p.id))) {
      groups.push({ project: p, tasks: projTasks });
    }
  });

  // Unassigned-project tasks for this member (if any)
  const orphanTasks = memberTasks.filter(t => !t.project_id || !projects.some(p => Number(p.id) === Number(t.project_id)));
  if (orphanTasks.length > 0) {
    groups.push({ project: { id: 0, name: "General / Unassigned Project", status: "Active" }, tasks: orphanTasks });
  }

  return groups;
}

// -------------------------------------------------------------
// UI RENDERING & NAVIGATION
// -------------------------------------------------------------
function renderEmptyMembersState() {
  const main = document.getElementById("mainContent");
  document.getElementById("stepCounterText").textContent = "0 Members";
  document.getElementById("completedCounterText").textContent = "Sync required";
  if (main) {
    main.innerHTML = `
      <div class="card" style="text-align:center; padding: 28px 20px;">
        <h3>No Team Members Synced</h3>
        <p style="margin-top:8px; color:var(--text-muted); font-size:13px;">
          Open the TeamPulse AI extension popup and click <strong>Sync DB</strong> to load your team members, projects, and tasks.
        </p>
      </div>
    `;
  }
}

function initMemberNavChips() {
  const container = document.getElementById("memberNavChips");
  if (!container) return;

  container.innerHTML = members.map((m, idx) => {
    const count = getMemberActiveTasks(m).length;
    const isUpdated = updatedLog.some(u => u.member === m.name);
    return `
      <button class="nav-chip ${idx === 0 ? "active" : ""} ${isUpdated ? "done" : ""}" data-index="${idx}" id="chip_${idx}">
        <span>${isUpdated ? "✅" : "👤"} ${escapeHtml(m.name)}</span>
        <span class="chip-count">${count}</span>
      </button>
    `;
  }).join("");

  container.querySelectorAll(".nav-chip").forEach(btn => {
    btn.addEventListener("click", () => {
      showMember(parseInt(btn.dataset.index, 10));
    });
  });
}

function showMember(index) {
  if (index < 0 || index >= members.length) return;
  currentIndex = index;
  const member = members[index];

  document.getElementById("stepCounterText").textContent = `Member ${index + 1} of ${members.length}`;
  const updatedMembersCount = new Set(updatedLog.map(u => u.member)).size;
  document.getElementById("completedCounterText").textContent = `${updatedMembersCount} of ${members.length} updated`;
  document.getElementById("progressBarFill").style.width = `${((index + 1) / members.length) * 100}%`;

  document.getElementById("currentMemberAvatar").textContent = (member.name || "M").charAt(0).toUpperCase();
  document.getElementById("currentMemberName").textContent = member.name || "Team Member";
  document.getElementById("currentMemberRole").textContent = member.role || "Member";
  document.getElementById("currentMemberEmail").textContent = member.email || "";
  document.getElementById("aiMemberName").textContent = member.name || "Member";

  document.querySelectorAll(".nav-chip").forEach((chip, idx) => {
    chip.classList.toggle("active", idx === index);
  });

  document.getElementById("btnPrevPerson").style.visibility = index === 0 ? "hidden" : "visible";
  document.getElementById("btnNextPerson").style.visibility = index === members.length - 1 ? "hidden" : "visible";

  // Reset AI pane input/result for this member
  const aiInput = document.getElementById("aiAnswerInput");
  const aiResult = document.getElementById("aiUpdateResult");
  if (aiInput) aiInput.value = "";
  if (aiResult) aiResult.classList.add("hidden");

  renderProjectBoards(member);
  renderAiTasksPreview(member);
}

// -------------------------------------------------------------
// WAY 1: DRAG & DROP BOARD (PROJECT-WISE, NO COMPLETED TASKS)
// -------------------------------------------------------------
function renderProjectBoards(member) {
  const container = document.getElementById("projectBoardsContainer");
  if (!container) return;

  const groups = getMemberProjectGroups(member);
  if (groups.length === 0) {
    container.innerHTML = `
      <div class="card empty-board-card">
        <p>🎉 <strong>${escapeHtml(member.name)}</strong> has no pending projects or active tasks.</p>
        <p style="font-size:11.5px; color:var(--text-muted); margin-top:4px;">Completed tasks are hidden automatically.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = groups.map(({ project, tasks: projTasks }) => {
    const columnsHtml = STATUS_COLUMNS.map(col => {
      const colTasks = projTasks.filter(t => normalizeTaskStatus(t.status) === col.key);

      const cardsHtml = colTasks.length > 0
        ? colTasks.map(t => `
            <div class="task-card" draggable="true" data-task-id="${t.id}">
              <div class="task-card-title">${escapeHtml(t.title)}</div>
              <div class="task-card-meta">
                <span class="priority-pill ${escapeHtml((t.priority || "Medium").toLowerCase())}">${escapeHtml(t.priority || "Medium")}</span>
                <span>#${t.id}</span>
              </div>
            </div>
          `).join("")
        : (col.isCompleteCol
            ? `<div class="drop-complete-hint">Drop task here to mark Completed</div>`
            : `<div class="col-empty">No tasks</div>`);

      return `
        <div class="kanban-col ${col.isCompleteCol ? "drop-complete-col" : ""}" data-status="${col.key}" data-project-id="${project.id}">
          <div class="kanban-col-header">
            <span>${col.label}</span>
            <span class="col-count">${colTasks.length}</span>
          </div>
          <div class="kanban-col-body">${cardsHtml}</div>
        </div>
      `;
    }).join("");

    return `
      <div class="project-board-card card">
        <div class="project-board-header">
          <div>
            <strong>📁 ${escapeHtml(project.name)}</strong>
            ${project.key ? `<span class="project-key-tag">${escapeHtml(project.key)}</span>` : ""}
          </div>
          <span class="active-task-badge">${projTasks.length} active task(s)</span>
        </div>
        <div class="kanban-grid">${columnsHtml}</div>
      </div>
    `;
  }).join("");

  // Wire HTML5 Drag & Drop
  container.querySelectorAll(".task-card").forEach(card => {
    card.addEventListener("dragstart", (e) => {
      draggedTaskId = Number(card.dataset.taskId);
      card.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", String(draggedTaskId));
    });
    card.addEventListener("dragend", () => {
      card.classList.remove("dragging");
      draggedTaskId = null;
    });
  });

  container.querySelectorAll(".kanban-col").forEach(col => {
    col.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      col.classList.add("drag-over");
    });
    col.addEventListener("dragleave", () => {
      col.classList.remove("drag-over");
    });
    col.addEventListener("drop", async (e) => {
      e.preventDefault();
      col.classList.remove("drag-over");
      const taskId = draggedTaskId || Number(e.dataTransfer.getData("text/plain"));
      const newStatus = col.dataset.status;
      if (!taskId || !newStatus) return;
      await handleTaskStatusChange(taskId, newStatus, "Drag & Drop");
    });
  });
}

// -------------------------------------------------------------
// WAY 2: AI AGENT STATUS UPDATER
// -------------------------------------------------------------
function renderAiTasksPreview(member) {
  const previewEl = document.getElementById("aiActiveTasksPreview");
  if (!previewEl) return;

  const groups = getMemberProjectGroups(member).filter(g => g.tasks.length > 0);
  if (groups.length === 0) {
    previewEl.innerHTML = `<div class="ai-empty">No active (non-completed) tasks assigned to ${escapeHtml(member.name)}.</div>`;
    return;
  }

  previewEl.innerHTML = groups.map(({ project, tasks: projTasks }) => `
    <div class="ai-proj-group">
      <div class="ai-proj-title">📁 ${escapeHtml(project.name)}</div>
      <ul class="ai-task-list">
        ${projTasks.map(t => `
          <li>
            <strong>${escapeHtml(t.title)}</strong>
            <span class="ai-status-tag">${escapeHtml(t.status || "to-do")}</span>
          </li>
        `).join("")}
      </ul>
    </div>
  `).join("");
}

async function handleAiAnswerSubmit(e) {
  e.preventDefault();
  const input = document.getElementById("aiAnswerInput");
  const btn = document.getElementById("btnAiUpdate");
  const resultBox = document.getElementById("aiUpdateResult");
  const answer = input.value.trim();
  if (!answer) return;

  const member = members[currentIndex];
  const activeTasks = getMemberActiveTasks(member);
  if (activeTasks.length === 0) {
    showToast("No active tasks for this member to update.");
    return;
  }

  btn.disabled = true;
  btn.textContent = "⏳ AI is analyzing...";

  try {
    let updates = null;
    if (aiConfig.provider !== "local" && aiConfig.apiKey) {
      try {
        updates = await analyzeTaskUpdatesWithLLM(member, activeTasks, answer);
      } catch (err) {
        console.warn("[TeamPulse] LLM analysis failed, falling back to local parser:", err);
      }
    }

    if (!updates || updates.length === 0) {
      updates = parseAiTaskUpdatesLocally(answer, activeTasks);
    }

    if (updates.length === 0) {
      resultBox.classList.remove("hidden");
      resultBox.innerHTML = `<p style="color:#b45309;">⚠️ Could not match any of ${escapeHtml(member.name)}'s active tasks in your answer. Mention the task name or keywords (e.g., <em>"completed webhook, moved UI to review"</em>).</p>`;
      return;
    }

    const applied = [];
    for (const u of updates) {
      const ok = await handleTaskStatusChange(u.task_id, u.new_status, "AI Agent", false);
      if (ok) applied.push(ok);
    }

    input.value = "";
    renderProjectBoards(member);
    renderAiTasksPreview(member);
    initMemberNavChips();

    resultBox.classList.remove("hidden");
    resultBox.innerHTML = `
      <div class="ai-success-title">✅ Updated ${applied.length} task(s) for ${escapeHtml(member.name)}:</div>
      <ul>
        ${applied.map(a => `<li><strong>${escapeHtml(a.taskTitle)}</strong>: <code>${escapeHtml(a.oldStatus)}</code> → <code>${escapeHtml(a.newStatus)}</code></li>`).join("")}
      </ul>
    `;
    showToast(`✅ AI updated ${applied.length} task(s)!`);
  } finally {
    btn.disabled = false;
    btn.textContent = "✨ Understand & Update Task Status";
  }
}

async function analyzeTaskUpdatesWithLLM(member, activeTasks, answer) {
  const tasksJson = activeTasks.map(t => {
    const p = projects.find(pr => Number(pr.id) === Number(t.project_id));
    return { id: t.id, title: t.title, project: p ? p.name : "General", current_status: t.status || "to-do" };
  });

  const prompt = `You are a task status updater. The user is giving an hourly status update for team member "${member.name}".
Active (non-completed) tasks for ${member.name}:
${JSON.stringify(tasksJson, null, 2)}

User's answer: "${answer}"

Return ONLY a valid JSON array of tasks whose status should be updated, using ONLY these statuses: "to-do", "on-going", "review", "deploy", "on-hold", "completed".
Format: [{"task_id": 123, "new_status": "completed"}]
If nothing should be updated, return [].`;

  let raw = "";
  if (aiConfig.provider === "openrouter") {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${aiConfig.apiKey}` },
      body: JSON.stringify({ model: aiConfig.aiModel || "openrouter/auto", messages: [{ role: "user", content: prompt }] })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    raw = data?.choices?.[0]?.message?.content || "";
  } else if (aiConfig.provider === "openai") {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${aiConfig.apiKey}` },
      body: JSON.stringify({ model: "gpt-4o-mini", messages: [{ role: "user", content: prompt }] })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    raw = data?.choices?.[0]?.message?.content || "";
  } else if (aiConfig.provider === "gemini") {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(aiConfig.apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }] })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  }

  const jsonMatch = raw.match(/\[[\s\S]*\]/);
  if (!jsonMatch) return [];
  const parsed = JSON.parse(jsonMatch[0]);
  return Array.isArray(parsed) ? parsed.filter(x => x.task_id && x.new_status) : [];
}

function parseAiTaskUpdatesLocally(answer, activeTasks) {
  const clauses = answer.split(/[.,;\n]+|\band\b/i).map(s => s.trim()).filter(Boolean);
  const results = [];
  const seenIds = new Set();

  const detectStatus = (text) => {
    if (/\b(deploy|deployed|deployment|release|shipped)\b/i.test(text)) return "deploy";
    if (/\b(completed?|done|finished|merged|resolved)\b/i.test(text)) return "completed";
    if (/\b(review|qa|testing|check)\b/i.test(text)) return "review";
    if (/\b(hold|blocked|stuck|waiting|paused)\b/i.test(text)) return "on-hold";
    if (/\b(working|started|progress|doing|on-going|ongoing|in progress)\b/i.test(text)) return "on-going";
    if (/\b(to-do|todo|pending|later)\b/i.test(text)) return "to-do";
    return null;
  };

  clauses.forEach(clause => {
    const status = detectStatus(clause);
    if (!status) return;
    const cl = clause.toLowerCase();

    // Match task by full title or overlapping significant words (>= 3 chars)
    let bestTask = null;
    let bestScore = 0;

    activeTasks.forEach(t => {
      if (seenIds.has(t.id)) return;
      const titleLower = (t.title || "").toLowerCase();
      if (cl.includes(titleLower)) {
        bestTask = t;
        bestScore = 999;
        return;
      }
      const words = titleLower.split(/\s+/).filter(w => w.length >= 3);
      const hits = words.filter(w => cl.includes(w)).length;
      if (hits > bestScore) {
        bestScore = hits;
        bestTask = t;
      }
    });

    if (bestTask && bestScore > 0) {
      seenIds.add(bestTask.id);
      results.push({ task_id: bestTask.id, new_status: status });
    }
  });

  // If single active task and user clearly stated a status without naming the task
  if (results.length === 0 && activeTasks.length === 1) {
    const status = detectStatus(answer);
    if (status) {
      results.push({ task_id: activeTasks[0].id, new_status: status });
    }
  }

  return results;
}

// -------------------------------------------------------------
// SUPABASE PATCH + TEAM UPDATE LOGGING
// -------------------------------------------------------------
async function handleTaskStatusChange(taskId, newStatus, method, reRender = true) {
  const taskIndex = tasks.findIndex(t => Number(t.id) === Number(taskId));
  if (taskIndex === -1) return null;

  const task = tasks[taskIndex];
  const oldStatus = task.status || "to-do";
  if (normalizeTaskStatus(oldStatus) === normalizeTaskStatus(newStatus)) {
    return null;
  }

  if (!session?.access_token) {
    showToast("🔐 Sign in on the extension's Manage tab to save status changes to Supabase.");
    return null;
  }

  try {
    await ensureValidSession();
    const res = await fetch(`${SUPABASE_CONFIG.url}/rest/v1/tasks?id=eq.${task.id}`, {
      method: "PATCH",
      headers: getHeaders({
        "Content-Type": "application/json",
        "Prefer": "return=representation"
      }),
      body: JSON.stringify({ status: newStatus })
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(errText || `HTTP ${res.status}`);
    }

    if (normalizeTaskStatus(newStatus) === "completed") {
      sessionCompletedTaskIds.add(Number(task.id));
    } else {
      sessionCompletedTaskIds.delete(Number(task.id));
    }

    tasks[taskIndex] = { ...task, status: newStatus };
    chrome.storage.local.set({ cachedTasks: tasks });

    const member = members[currentIndex];
    const proj = projects.find(p => Number(p.id) === Number(task.project_id));
    const entry = {
      member: member?.name || task.assignee || "Team Member",
      project: proj?.name || "General",
      taskTitle: task.title,
      oldStatus,
      newStatus,
      method,
      time: new Date().toISOString()
    };
    updatedLog.push(entry);

    // Also log into teamUpdates history
    const nowIso = new Date().toISOString();
    chrome.storage.local.get(["teamUpdates"], (data) => {
      const existing = data.teamUpdates || [];
      existing.unshift({
        id: `upd_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        member: entry.member,
        project: entry.project,
        status: newStatus === "completed" ? "Completed" : (newStatus === "review" ? "Review" : (newStatus === "on-hold" ? "Blocked" : "In Progress")),
        tasks: `[${method}] ${task.title}: ${oldStatus} → ${newStatus}`,
        blockers: "",
        date: nowIso.slice(0, 16),
        timestamp: nowIso
      });
      chrome.storage.local.set({ teamUpdates: existing });
    });

    if (reRender) {
      renderProjectBoards(member);
      renderAiTasksPreview(member);
      initMemberNavChips();
      showToast(`✅ "${task.title}" → ${newStatus}`);
    }

    return entry;
  } catch (err) {
    showToast(`⚠️ Failed to update: ${err.message}`);
    return null;
  }
}

// -------------------------------------------------------------
// CONTROLS & COMPLETION
// -------------------------------------------------------------
function initControls() {
  document.getElementById("btnReplayAudio")?.addEventListener("click", playChimeSound);
  document.getElementById("btnPrevPerson")?.addEventListener("click", () => {
    if (currentIndex > 0) showMember(currentIndex - 1);
  });
  document.getElementById("btnNextPerson")?.addEventListener("click", () => {
    if (currentIndex < members.length - 1) showMember(currentIndex + 1);
  });

  const btnBoard = document.getElementById("btnModeBoard");
  const btnAi = document.getElementById("btnModeAi");
  const boardPane = document.getElementById("boardModePane");
  const aiPane = document.getElementById("aiModePane");

  btnBoard?.addEventListener("click", () => {
    activeMode = "board";
    btnBoard.classList.add("active");
    btnAi.classList.remove("active");
    boardPane.classList.remove("hidden");
    aiPane.classList.add("hidden");
  });

  btnAi?.addEventListener("click", () => {
    activeMode = "ai";
    btnAi.classList.add("active");
    btnBoard.classList.remove("active");
    aiPane.classList.remove("hidden");
    boardPane.classList.add("hidden");
    document.getElementById("aiAnswerInput")?.focus();
  });

  document.getElementById("aiStatusForm")?.addEventListener("submit", handleAiAnswerSubmit);

  document.getElementById("btnFinishCheckin")?.addEventListener("click", () => {
    sessionCompletedTaskIds.clear();
    if (members[currentIndex]) {
      renderProjectBoards(members[currentIndex]);
      renderAiTasksPreview(members[currentIndex]);
      initMemberNavChips();
    }
    chrome.runtime.sendMessage({ type: "CLEAR_BADGE" });
    const overlay = document.getElementById("completionOverlay");
    const summaryText = document.getElementById("completionSummaryText");
    const listEl = document.getElementById("loggedSummaryList");

    if (summaryText) {
      summaryText.textContent = updatedLog.length > 0
        ? `Updated ${updatedLog.length} task status(es) across your team.`
        : "Check-in closed with no status changes.";
    }
    if (listEl) {
      listEl.innerHTML = updatedLog.map(u => `
        <div class="summary-row">
          <span><strong>${escapeHtml(u.member)}</strong> (${escapeHtml(u.project)}): ${escapeHtml(u.taskTitle)}</span>
          <span class="badge-status">${escapeHtml(u.oldStatus)} → ${escapeHtml(u.newStatus)}</span>
        </div>
      `).join("");
    }
    overlay?.classList.remove("hidden");
  });

  document.getElementById("btnCloseWindow")?.addEventListener("click", () => window.close());
}

function showToast(msg) {
  const toast = document.getElementById("reminderToast");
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
