const {
  app,
  BrowserWindow,
  ipcMain,
  screen,
  shell,
  Tray,
  Menu,
  Notification,
  globalShortcut,
  nativeImage
} = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { pathToFileURL } = require("url");

const EXTENSION_DIR = path.resolve(__dirname, "..", "chrome-extension");
const REPO_ROOT = path.resolve(__dirname, "..");
const STORAGE_FILE = path.join(app.getPath("userData"), "teampulse-storage.json");

const DEFAULT_INTERVAL_MINUTES = 60;
const DEFAULT_DAILY_SUMMARY_SCHEDULE = {
  enabled: true,
  time: "18:30",
  days: [1, 2, 3, 4, 5, 6],
  lastTriggeredDate: ""
};

let widgetWindow = null;
let panelWindow = null;
let reminderWindow = null;
let dailySummaryWindow = null;
let tray = null;

let dragStartCursorX = 0;
let dragStartCursorY = 0;
let dragStartWinX = 0;
let dragStartWinY = 0;

let hourlyTimer = null;
let snoozeTimer = null;
let dailyCheckTimer = null;
let dailySnoozeTimer = null;
let nextHourlyFireAt = null;
let kbServerProcess = null;

function checkKbServerHealth() {
  return new Promise((resolve) => {
    const req = http.get("http://127.0.0.1:5000/health", { timeout: 1200 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureKbServerRunning() {
  const isUp = await checkKbServerHealth();
  if (isUp || kbServerProcess) return;

  const pythonExe = process.platform === "win32" ? "python" : "python3";
  try {
    kbServerProcess = spawn(
      pythonExe,
      ["-m", "uvicorn", "server.main:app", "--host", "127.0.0.1", "--port", "5000"],
      {
        cwd: REPO_ROOT,
        windowsHide: true,
        stdio: "ignore"
      }
    );
    kbServerProcess.on("exit", () => {
      kbServerProcess = null;
    });
    kbServerProcess.on("error", (err) => {
      console.error("[TeamPulse Desktop] Failed to start KB server:", err);
      kbServerProcess = null;
    });
  } catch (err) {
    console.error("[TeamPulse Desktop] Error spawning KB server:", err);
  }
}

// --- Persistent JSON Storage (replaces chrome.storage.local) ---
function readStore() {
  try {
    if (fs.existsSync(STORAGE_FILE)) {
      return JSON.parse(fs.readFileSync(STORAGE_FILE, "utf8")) || {};
    }
  } catch (err) {
    console.error("[TeamPulse Desktop] Failed to read storage:", err);
  }
  return {};
}

function writeStore(data) {
  try {
    fs.mkdirSync(path.dirname(STORAGE_FILE), { recursive: true });
    fs.writeFileSync(STORAGE_FILE, JSON.stringify(data, null, 2), "utf8");
  } catch (err) {
    console.error("[TeamPulse Desktop] Failed to write storage:", err);
  }
}

function getStorageKeys(keys) {
  const store = readStore();
  if (keys == null) return { ...store };
  if (typeof keys === "string") {
    return keys in store ? { [keys]: store[keys] } : {};
  }
  if (Array.isArray(keys)) {
    const out = {};
    for (const k of keys) {
      if (k in store) out[k] = store[k];
    }
    return out;
  }
  if (typeof keys === "object") {
    const out = {};
    for (const [k, defVal] of Object.entries(keys)) {
      out[k] = k in store ? store[k] : defVal;
    }
    return out;
  }
  return {};
}

function setStorageItems(items) {
  if (!items || typeof items !== "object") return;
  const store = readStore();
  Object.assign(store, items);
  writeStore(store);
}

function removeStorageKeys(keys) {
  const store = readStore();
  const list = Array.isArray(keys) ? keys : [keys];
  for (const k of list) delete store[k];
  writeStore(store);
}

// --- Widget Position & Docking Helpers ---
const WIDGET_DIMS = {
  sm: { width: 54, height: 64 },
  md: { width: 64, height: 76 },
  lg: { width: 76, height: 88 }
};

function getWidgetConfig() {
  const data = getStorageKeys({
    desktopDockSide: "right",
    desktopWidgetX: null,
    desktopWidgetY: null,
    desktopWidgetSize: "md"
  });
  const dockSide = ["left", "right", "free"].includes(data.desktopDockSide)
    ? data.desktopDockSide
    : "right";
  const size = ["sm", "md", "lg"].includes(data.desktopWidgetSize)
    ? data.desktopWidgetSize
    : "md";
  return {
    dockSide,
    size,
    x: typeof data.desktopWidgetX === "number" ? data.desktopWidgetX : null,
    y: typeof data.desktopWidgetY === "number" ? data.desktopWidgetY : null
  };
}

function positionWidget(dockSide, yOverride = null, xOverride = null) {
  if (!widgetWindow || widgetWindow.isDestroyed()) return;
  const workArea = screen.getPrimaryDisplay().workArea;
  const [winW, winH] = widgetWindow.getSize();

  let x;
  if (dockSide === "left") {
    x = workArea.x;
  } else if (dockSide === "free" && typeof xOverride === "number") {
    x = Math.max(workArea.x + 8, Math.min(workArea.x + workArea.width - winW - 8, xOverride));
  } else {
    x = workArea.x + workArea.width - winW;
  }

  const defaultY = workArea.y + Math.round((workArea.height - winH) * 0.42);
  let y = typeof yOverride === "number" ? yOverride : defaultY;
  y = Math.max(workArea.y + 8, Math.min(workArea.y + workArea.height - winH - 8, y));

  widgetWindow.setPosition(Math.round(x), Math.round(y));
  widgetWindow.webContents.send("desktop:dock-side", dockSide);
}

function applyWidgetSize(size) {
  if (!widgetWindow || widgetWindow.isDestroyed()) return;
  const dims = WIDGET_DIMS[size] || WIDGET_DIMS.md;
  widgetWindow.setSize(dims.width, dims.height);
  setStorageItems({ desktopWidgetSize: size });
  const { dockSide, x, y } = getWidgetConfig();
  positionWidget(dockSide, y, x);
  widgetWindow.webContents.send("desktop:widget-size", size);
}

function positionPanelNextToWidget() {
  if (!panelWindow || panelWindow.isDestroyed() || !widgetWindow || widgetWindow.isDestroyed()) return;
  const workArea = screen.getPrimaryDisplay().workArea;
  const [panelW, panelH] = panelWindow.getSize();
  const [widgetX, widgetY] = widgetWindow.getPosition();
  const [widgetW] = widgetWindow.getSize();
  const widgetCenterX = widgetX + widgetW / 2;
  const screenMidX = workArea.x + workArea.width / 2;

  let x = widgetCenterX >= screenMidX
    ? widgetX - panelW - 8
    : widgetX + widgetW + 8;

  // Clamp X & Y inside workArea
  x = Math.max(workArea.x + 8, Math.min(workArea.x + workArea.width - panelW - 8, x));
  let y = widgetY - Math.round(panelH * 0.28);
  y = Math.max(workArea.y + 8, Math.min(workArea.y + workArea.height - panelH - 8, y));

  panelWindow.setPosition(Math.round(x), Math.round(y));
}

// --- Windows Creation ---
function createFloatingWidget() {
  const { dockSide, size, x, y } = getWidgetConfig();
  const dims = WIDGET_DIMS[size] || WIDGET_DIMS.md;

  widgetWindow = new BrowserWindow({
    width: dims.width,
    height: dims.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false
    }
  });

  widgetWindow.setAlwaysOnTop(true, "screen-saver");
  widgetWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  widgetWindow.loadFile(path.join(__dirname, "floating-widget.html"));

  widgetWindow.once("ready-to-show", () => {
    positionWidget(dockSide, y, x);
    widgetWindow.webContents.send("desktop:widget-size", size);
    widgetWindow.showInactive();
    const { hasPendingPrompt } = getStorageKeys({ hasPendingPrompt: false });
    widgetWindow.webContents.send("desktop:badge-update", { hasBadge: Boolean(hasPendingPrompt) });
  });

  widgetWindow.on("closed", () => {
    widgetWindow = null;
  });
}

function createPanelWindow() {
  panelWindow = new BrowserWindow({
    width: 470,
    height: 670,
    minWidth: 400,
    minHeight: 520,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: false,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: true,
      sandbox: false
    }
  });

  panelWindow.setAlwaysOnTop(true, "screen-saver");
  panelWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  panelWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });
  panelWindow.loadFile(path.join(__dirname, "panel-shell.html"));

  panelWindow.on("close", (e) => {
    if (!app.isQuiting) {
      e.preventDefault();
      panelWindow.hide();
    }
  });
}

function togglePanel(tabId = null) {
  if (!panelWindow || panelWindow.isDestroyed()) {
    createPanelWindow();
  }
  if (panelWindow.isVisible() && !tabId) {
    panelWindow.hide();
    return;
  }
  positionPanelNextToWidget();
  panelWindow.setAlwaysOnTop(true, "screen-saver");
  panelWindow.show();
  panelWindow.moveTop();
  panelWindow.focus();
  clearBadge();
  if (tabId) {
    panelWindow.webContents.send("desktop:switch-tab", tabId);
  }
}

function openReminderPopup() {
  if (reminderWindow && !reminderWindow.isDestroyed()) {
    reminderWindow.show();
    reminderWindow.focus();
    return;
  }

  reminderWindow = new BrowserWindow({
    width: 560,
    height: 680,
    alwaysOnTop: true,
    title: "TeamPulse AI — Hourly Check-in",
    icon: path.join(EXTENSION_DIR, "icons", "icon128.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false
    }
  });

  reminderWindow.setAlwaysOnTop(true, "screen-saver");
  reminderWindow.loadFile(path.join(EXTENSION_DIR, "reminder.html"));
  reminderWindow.on("closed", () => {
    reminderWindow = null;
  });
}

function openDailySummaryPopup() {
  if (dailySummaryWindow && !dailySummaryWindow.isDestroyed()) {
    dailySummaryWindow.show();
    dailySummaryWindow.focus();
    return;
  }

  dailySummaryWindow = new BrowserWindow({
    width: 820,
    height: 740,
    alwaysOnTop: true,
    title: "TeamPulse AI — Daily Summary",
    icon: path.join(EXTENSION_DIR, "icons", "icon128.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false
    }
  });

  dailySummaryWindow.setAlwaysOnTop(true, "screen-saver");
  dailySummaryWindow.loadFile(path.join(EXTENSION_DIR, "daily-summary.html"));
  dailySummaryWindow.on("closed", () => {
    dailySummaryWindow = null;
  });
}

function clearBadge() {
  setStorageItems({ hasPendingPrompt: false });
  if (widgetWindow && !widgetWindow.isDestroyed()) {
    widgetWindow.webContents.send("desktop:badge-update", { hasBadge: false });
  }
}

function setBadgePending() {
  setStorageItems({ hasPendingPrompt: true });
  if (widgetWindow && !widgetWindow.isDestroyed()) {
    widgetWindow.webContents.send("desktop:badge-update", { hasBadge: true });
  }
}

// --- Alarms & Notifications ---
function setupHourlyAlarm() {
  if (hourlyTimer) {
    clearInterval(hourlyTimer);
    hourlyTimer = null;
  }
  const { reminderInterval } = getStorageKeys({ reminderInterval: DEFAULT_INTERVAL_MINUTES });
  const mins = parseInt(reminderInterval, 10);
  if (mins === 0) {
    nextHourlyFireAt = null;
    return;
  }
  const periodMs = (isNaN(mins) ? DEFAULT_INTERVAL_MINUTES : mins) * 60 * 1000;
  nextHourlyFireAt = Date.now() + periodMs;
  hourlyTimer = setInterval(() => {
    nextHourlyFireAt = Date.now() + periodMs;
    triggerHourlyNotification();
  }, periodMs);
}

function triggerHourlyNotification() {
  const { notificationsEnabled } = getStorageKeys({ notificationsEnabled: true });
  if (notificationsEnabled === false) return;

  setBadgePending();

  if (Notification.isSupported()) {
    const notif = new Notification({
      title: "TeamPulse AI — Hourly Check-in",
      body: "Time for team updates! Opening the team standup check-in window now.",
      icon: path.join(EXTENSION_DIR, "icons", "icon128.png")
    });
    notif.on("click", () => openReminderPopup());
    notif.show();
  }

  openReminderPopup();
}

function setupDailySummaryAlarm() {
  if (dailyCheckTimer) {
    clearInterval(dailyCheckTimer);
    dailyCheckTimer = null;
  }
  const { dailySummarySchedule } = getStorageKeys({ dailySummarySchedule: DEFAULT_DAILY_SUMMARY_SCHEDULE });
  const sched = dailySummarySchedule || DEFAULT_DAILY_SUMMARY_SCHEDULE;
  if (!sched.enabled) return;

  dailyCheckTimer = setInterval(() => {
    checkAndTriggerDailySummary();
  }, 60 * 1000);
}

function checkAndTriggerDailySummary() {
  const { dailySummarySchedule } = getStorageKeys({ dailySummarySchedule: DEFAULT_DAILY_SUMMARY_SCHEDULE });
  const sched = dailySummarySchedule;
  if (!sched || !sched.enabled || !sched.time) return;

  const now = new Date();
  const day = now.getDay();
  const allowedDays = Array.isArray(sched.days) ? sched.days : [];
  if (!allowedDays.includes(day)) return;

  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const todayKey = `${y}-${m}-${d}`;
  if (sched.lastTriggeredDate === todayKey) return;

  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  if (`${hh}:${mm}` < sched.time) return;

  setStorageItems({ dailySummarySchedule: { ...sched, lastTriggeredDate: todayKey } });
  triggerDailySummaryPopup();
}

function triggerDailySummaryPopup() {
  if (Notification.isSupported()) {
    const notif = new Notification({
      title: "TeamPulse AI — Daily Team Summary Ready",
      body: "Click to view today's updates, GitHub commits, and tasks.",
      icon: path.join(EXTENSION_DIR, "icons", "icon128.png")
    });
    notif.on("click", () => openDailySummaryPopup());
    notif.show();
  }
  openDailySummaryPopup();
}

// --- System Tray & Context Menus ---
function buildContextMenu() {
  const { dockSide, size } = getWidgetConfig();
  return Menu.buildFromTemplate([
    { label: "Open TeamPulse AI Panel", click: () => togglePanel() },
    { label: "Hourly Standup Check-in", click: () => openReminderPopup() },
    { label: "Daily Summary", click: () => openDailySummaryPopup() },
    { type: "separator" },
    {
      label: "Floating Icon Size",
      submenu: [
        { label: "Small", type: "radio", checked: size === "sm", click: () => applyWidgetSize("sm") },
        { label: "Medium", type: "radio", checked: size === "md", click: () => applyWidgetSize("md") },
        { label: "Large", type: "radio", checked: size === "lg", click: () => applyWidgetSize("lg") }
      ]
    },
    {
      label: "Snap to Right Edge",
      enabled: dockSide !== "right",
      click: () => {
        const { y } = getWidgetConfig();
        setStorageItems({ desktopDockSide: "right" });
        positionWidget("right", y);
        if (panelWindow && panelWindow.isVisible()) positionPanelNextToWidget();
      }
    },
    {
      label: "Snap to Left Edge",
      enabled: dockSide !== "left",
      click: () => {
        const { y } = getWidgetConfig();
        setStorageItems({ desktopDockSide: "left" });
        positionWidget("left", y);
        if (panelWindow && panelWindow.isVisible()) positionPanelNextToWidget();
      }
    },
    {
      label: widgetWindow && widgetWindow.isVisible() ? "Hide Floating Icon" : "Show Floating Icon",
      click: () => {
        if (!widgetWindow) return;
        if (widgetWindow.isVisible()) widgetWindow.hide();
        else widgetWindow.showInactive();
      }
    },
    { type: "separator" },
    {
      label: "Quit TeamPulse AI",
      click: () => {
        app.isQuiting = true;
        app.quit();
      }
    }
  ]);
}

function createTray() {
  const iconPath = path.join(EXTENSION_DIR, "icons", "icon48.png");
  const trayIcon = nativeImage.createFromPath(iconPath);
  tray = new Tray(trayIcon);
  tray.setToolTip("TeamPulse AI — Floating Desktop Widget (Ctrl+Shift+Space)");
  tray.setContextMenu(buildContextMenu());
  tray.on("click", () => togglePanel());
  tray.on("right-click", () => tray.popUpContextMenu(buildContextMenu()));
}

// --- IPC Handlers ---
function registerIpc() {
  ipcMain.on("desktop:get-extension-base-url", (e) => {
    e.returnValue = pathToFileURL(EXTENSION_DIR).href;
  });

  ipcMain.handle("chrome:storage-get", (_e, keys) => getStorageKeys(keys));
  ipcMain.handle("chrome:storage-set", (_e, items) => {
    setStorageItems(items);
    return true;
  });
  ipcMain.handle("chrome:storage-remove", (_e, keys) => {
    removeStorageKeys(keys);
    return true;
  });

  ipcMain.handle("chrome:runtime-message", (_e, request) => {
    if (!request || !request.type) return null;
    switch (request.type) {
      case "GET_ALARM_STATUS":
        return {
          alarm: nextHourlyFireAt ? { scheduledTime: nextHourlyFireAt } : null
        };
      case "UPDATE_INTERVAL": {
        const parsed = parseInt(request.minutes, 10);
        const minutes = isNaN(parsed) ? DEFAULT_INTERVAL_MINUTES : parsed;
        setStorageItems({ reminderInterval: minutes });
        setupHourlyAlarm();
        return { success: true, interval: minutes };
      }
      case "TRIGGER_TEST_REMINDER":
        triggerHourlyNotification();
        return { success: true };
      case "OPEN_REMINDER_POPUP":
        openReminderPopup();
        return { success: true };
      case "CLEAR_BADGE":
        clearBadge();
        return { success: true };
      case "UPDATE_DAILY_SUMMARY_SCHEDULE":
        setStorageItems({ dailySummarySchedule: request.schedule });
        setupDailySummaryAlarm();
        return { success: true };
      case "TEST_DAILY_SUMMARY_POPUP":
        triggerDailySummaryPopup();
        return { success: true };
      case "SNOOZE_DAILY_SUMMARY": {
        const mins = parseInt(request.minutes, 10) || 15;
        if (dailySnoozeTimer) clearTimeout(dailySnoozeTimer);
        dailySnoozeTimer = setTimeout(() => triggerDailySummaryPopup(), mins * 60 * 1000);
        return { success: true };
      }
      case "SNOOZE_REMINDER": {
        const mins = parseInt(request.minutes, 10) || 10;
        if (snoozeTimer) clearTimeout(snoozeTimer);
        snoozeTimer = setTimeout(() => triggerHourlyNotification(), mins * 60 * 1000);
        return { success: true };
      }
      default:
        return null;
    }
  });

  ipcMain.on("chrome:open-external-or-popup", (_e, url) => {
    if (String(url).includes("popup.html")) {
      togglePanel();
    }
  });

  ipcMain.on("desktop:toggle-panel", () => togglePanel());
  ipcMain.on("desktop:open-panel", (_e, tabId) => togglePanel(tabId));
  ipcMain.on("desktop:close-panel", () => {
    if (panelWindow && !panelWindow.isDestroyed()) panelWindow.hide();
  });
  ipcMain.on("desktop:minimize-panel", () => {
    if (panelWindow && !panelWindow.isDestroyed()) panelWindow.hide();
  });
  ipcMain.on("desktop:toggle-widget-visibility", () => {
    if (!widgetWindow || widgetWindow.isDestroyed()) return;
    if (widgetWindow.isVisible()) widgetWindow.hide();
    else widgetWindow.showInactive();
  });

  ipcMain.on("desktop:widget-drag-start", () => {
    if (!widgetWindow || widgetWindow.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const [winX, winY] = widgetWindow.getPosition();
    dragStartCursorX = cursor.x;
    dragStartCursorY = cursor.y;
    dragStartWinX = winX;
    dragStartWinY = winY;
  });

  ipcMain.on("desktop:widget-drag-move", () => {
    if (!widgetWindow || widgetWindow.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const workArea = screen.getPrimaryDisplay().workArea;
    const [winW, winH] = widgetWindow.getSize();

    let nextX = dragStartWinX + (cursor.x - dragStartCursorX);
    let nextY = dragStartWinY + (cursor.y - dragStartCursorY);
    nextX = Math.max(workArea.x, Math.min(workArea.x + workArea.width - winW, nextX));
    nextY = Math.max(workArea.y + 4, Math.min(workArea.y + workArea.height - winH - 4, nextY));

    widgetWindow.setPosition(Math.round(nextX), Math.round(nextY));
    widgetWindow.webContents.send("desktop:dock-side", "free");
  });

  ipcMain.on("desktop:widget-drag-end", () => {
    if (!widgetWindow || widgetWindow.isDestroyed()) return;
    const workArea = screen.getPrimaryDisplay().workArea;
    const [curX, curY] = widgetWindow.getPosition();
    const [winW] = widgetWindow.getSize();

    const snapThreshold = 26;
    let dockSide = "free";
    if (curX - workArea.x <= snapThreshold) {
      dockSide = "left";
    } else if (workArea.x + workArea.width - (curX + winW) <= snapThreshold) {
      dockSide = "right";
    }

    setStorageItems({ desktopDockSide: dockSide, desktopWidgetX: curX, desktopWidgetY: curY });
    positionWidget(dockSide, curY, curX);
    if (panelWindow && panelWindow.isVisible()) {
      positionPanelNextToWidget();
    }
  });

  ipcMain.on("desktop:widget-context-menu", () => {
    if (!widgetWindow || widgetWindow.isDestroyed()) return;
    buildContextMenu().popup({ window: widgetWindow });
  });
}

// --- App Lifecycle ---
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (widgetWindow && !widgetWindow.isDestroyed()) widgetWindow.showInactive();
    togglePanel();
  });

  app.whenReady().then(() => {
    ensureKbServerRunning();
    registerIpc();
    createFloatingWidget();
    createPanelWindow();
    createTray();
    setupHourlyAlarm();
    setupDailySummaryAlarm();

    globalShortcut.register("CommandOrControl+Shift+Space", () => {
      togglePanel();
    });
  });

  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    if (kbServerProcess && !kbServerProcess.killed) {
      try {
        kbServerProcess.kill();
      } catch (_) {}
      kbServerProcess = null;
    }
  });

  app.on("window-all-closed", (e) => {
    e.preventDefault();
  });
}
