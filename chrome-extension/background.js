// TeamPulse AI - Background Service Worker (Manifest V3)

const ALARM_NAME = "hourly_team_update_alarm";
const SNOOZE_ALARM_NAME = "team_update_snooze_alarm";
const DAILY_SUMMARY_CHECK_ALARM = "daily_summary_check_alarm";
const DAILY_SUMMARY_SNOOZE_ALARM = "daily_summary_snooze_alarm";
const DEFAULT_INTERVAL_MINUTES = 60;

const DEFAULT_DAILY_SUMMARY_SCHEDULE = {
  enabled: false,
  time: "19:30",
  days: [1, 2, 3, 4, 5], // Mon-Fri
  lastTriggeredDate: ""
};

function getLocalDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getLocalTimeHHMM(d = new Date()) {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// Initialize alarms on extension install or update
chrome.runtime.onInstalled.addListener(async (details) => {
  console.log("[TeamPulse] Extension installed/updated:", details.reason);
  await setupHourlyAlarm();
  await setupDailySummaryAlarm();
  
  // Initialize default storage settings if not set
  chrome.storage.local.get(["reminderInterval", "notificationsEnabled", "teamUpdates", "dailySummarySchedule"], (result) => {
    const defaults = {};
    if (result.reminderInterval === undefined) defaults.reminderInterval = DEFAULT_INTERVAL_MINUTES;
    if (result.notificationsEnabled === undefined) defaults.notificationsEnabled = true;
    if (!result.teamUpdates) defaults.teamUpdates = [];
    if (!result.dailySummarySchedule) defaults.dailySummarySchedule = DEFAULT_DAILY_SUMMARY_SCHEDULE;
    if (Object.keys(defaults).length > 0) {
      chrome.storage.local.set(defaults);
    }
  });
});

// Re-register on browser startup
chrome.runtime.onStartup.addListener(async () => {
  await setupHourlyAlarm();
  await setupDailySummaryAlarm();
});

// Configure or reschedule the hourly alarm
async function setupHourlyAlarm() {
  chrome.storage.local.get(["reminderInterval"], (data) => {
    const parsed = parseInt(data.reminderInterval, 10);
    const minutes = data.reminderInterval !== undefined && !isNaN(parsed)
      ? parsed
      : DEFAULT_INTERVAL_MINUTES;

    // Clear any existing alarms first
    chrome.alarms.clear(ALARM_NAME, () => {
      chrome.alarms.clear(SNOOZE_ALARM_NAME);
      if (minutes <= 0) {
        console.log("[TeamPulse] Hourly update alarm is turned OFF.");
        return;
      }
      chrome.alarms.create(ALARM_NAME, {
        delayInMinutes: minutes,
        periodInMinutes: minutes
      });
      console.log(`[TeamPulse] Hourly update alarm set to fire every ${minutes} minute(s).`);
    });
  });
}

// Alarm Listener
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME || alarm.name === SNOOZE_ALARM_NAME) {
    console.log(`[TeamPulse] Alarm triggered: ${alarm.name}`);
    await triggerHourlyNotification();
  } else if (alarm.name === DAILY_SUMMARY_CHECK_ALARM) {
    await checkAndTriggerDailySummary();
  } else if (alarm.name === DAILY_SUMMARY_SNOOZE_ALARM) {
    await triggerDailySummaryPopup();
  }
});

async function setupDailySummaryAlarm() {
  chrome.storage.local.get(["dailySummarySchedule"], (data) => {
    const sched = data.dailySummarySchedule || DEFAULT_DAILY_SUMMARY_SCHEDULE;
    chrome.alarms.clear(DAILY_SUMMARY_CHECK_ALARM, () => {
      if (!sched.enabled) {
        console.log("[TeamPulse] Daily Summary schedule is turned OFF.");
        return;
      }
      chrome.alarms.create(DAILY_SUMMARY_CHECK_ALARM, {
        delayInMinutes: 1,
        periodInMinutes: 1
      });
      console.log(`[TeamPulse] Daily Summary check alarm active (${sched.time}, days: ${(sched.days || []).join(",")}).`);
    });
  });
}

async function checkAndTriggerDailySummary() {
  chrome.storage.local.get(["dailySummarySchedule"], async (data) => {
    const sched = data.dailySummarySchedule;
    if (!sched || !sched.enabled || !sched.time) return;

    const now = new Date();
    const day = now.getDay();
    const allowedDays = Array.isArray(sched.days) ? sched.days : [];
    if (!allowedDays.includes(day)) return;

    const todayKey = getLocalDateKey(now);
    if (sched.lastTriggeredDate === todayKey) return;

    const currentHHMM = getLocalTimeHHMM(now);
    if (currentHHMM < sched.time) return;

    const updated = { ...sched, lastTriggeredDate: todayKey };
    chrome.storage.local.set({ dailySummarySchedule: updated }, () => {
      triggerDailySummaryPopup();
    });
  });
}

async function triggerDailySummaryPopup() {
  const notifId = `daily_summary_${Date.now()}`;
  chrome.notifications.create(notifId, {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: "📊 Daily Team Summary Ready",
    message: "Click Continue in the popup to view today's updates, GitHub commits, and tasks for all employees.",
    priority: 2,
    requireInteraction: true
  });
  openDailySummaryPopup();
}

function openDailySummaryPopup() {
  chrome.windows.getAll({ populate: true, windowTypes: ["popup"] }, (windows) => {
    const existing = windows.find((w) => w.tabs && w.tabs.some((t) => t.url && t.url.includes("daily-summary.html")));
    if (existing) {
      chrome.windows.update(existing.id, { focused: true });
    } else {
      chrome.windows.create({
        url: "daily-summary.html",
        type: "popup",
        width: 820,
        height: 740,
        focused: true
      });
    }
  });
}

// Trigger Notification, play sound, set badge, and automatically open person-by-person check-in window
async function triggerHourlyNotification() {
  chrome.storage.local.get(["notificationsEnabled"], (data) => {
    if (data.notificationsEnabled === false) {
      console.log("[TeamPulse] Notifications are disabled by user.");
      return;
    }

    const notificationId = `team_update_${Date.now()}`;
    const options = {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "⏰ Hourly Team Check-in",
      message: "Time for team updates! Opening the team standup check-in window now.",
      priority: 2,
      requireInteraction: true,
      buttons: [
        { title: "📝 Open Standup" },
        { title: "⏳ Snooze 10m" }
      ]
    };

    chrome.notifications.create(notificationId, options, (createdId) => {
      console.log("[TeamPulse] Notification created:", createdId);
    });

    // Set badge indicator on extension icon
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#ef4444" }); // Red alert

    // Save prompt time
    chrome.storage.local.set({
      lastPromptAt: new Date().toISOString(),
      hasPendingPrompt: true
    });

    // Automatically open the floating standup popup window for person-by-person check-in!
    openReminderPopup();
  });
}

// Automatically open the floating person-by-person check-in window
function openReminderPopup() {
  chrome.windows.getAll({ populate: true, windowTypes: ['popup'] }, (windows) => {
    const existing = windows.find(w => w.tabs && w.tabs.some(t => t.url && t.url.includes("reminder.html")));
    if (existing) {
      chrome.windows.update(existing.id, { focused: true });
    } else {
      chrome.windows.create({
        url: "reminder.html",
        type: "popup",
        width: 780,
        height: 700,
        focused: true
      });
    }
  });
}

// Handle notification button clicks
chrome.notifications.onButtonClicked.addListener((notifId, buttonIndex) => {
  if (notifId.startsWith("daily_summary_")) {
    openDailySummaryPopup();
    chrome.notifications.clear(notifId);
    return;
  }
  if (buttonIndex === 0) {
    // Button 0: "Open Standup"
    openReminderPopup();
  } else if (buttonIndex === 1) {
    // Button 1: "Snooze 10m"
    snoozeReminder(10);
  }
  chrome.notifications.clear(notifId);
});

// Handle notification body click
chrome.notifications.onClicked.addListener((notifId) => {
  if (notifId.startsWith("daily_summary_")) {
    openDailySummaryPopup();
  } else {
    openReminderPopup();
  }
  chrome.notifications.clear(notifId);
});

// Snooze helper
function snoozeReminder(minutes = 10) {
  chrome.alarms.create(SNOOZE_ALARM_NAME, {
    delayInMinutes: minutes
  });
  chrome.action.setBadgeText({ text: "zZ" });
  chrome.action.setBadgeBackgroundColor({ color: "#f59e0b" }); // Amber
  console.log(`[TeamPulse] Snoozed for ${minutes} minutes.`);
}

// Open extension popup or sidepanel
function openExtensionView() {
  chrome.action.setBadgeText({ text: "" }); // Clear badge
  chrome.storage.local.set({ hasPendingPrompt: false });

  // If sidePanel is supported, open it or prompt popup
  if (chrome.sidePanel && chrome.sidePanel.open) {
    chrome.windows.getCurrent((window) => {
      if (window?.id) {
        chrome.sidePanel.open({ windowId: window.id }).catch(() => {
          // Fallback if window not focused
          chrome.action.openPopup?.();
        });
      }
    });
  } else if (chrome.action.openPopup) {
    chrome.action.openPopup();
  }
}

// Handle runtime messages from popup and sidepanel
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === "GET_ALARM_STATUS") {
    chrome.alarms.get(ALARM_NAME, (alarm) => {
      sendResponse({ alarm });
    });
    return true; // Keep message channel open for async response
  }

  if (request.type === "UPDATE_INTERVAL") {
    const parsed = parseInt(request.minutes, 10);
    const minutes = isNaN(parsed) ? DEFAULT_INTERVAL_MINUTES : parsed;
    chrome.storage.local.set({ reminderInterval: minutes }, async () => {
      await setupHourlyAlarm();
      sendResponse({ success: true, interval: minutes });
    });
    return true;
  }

  if (request.type === "TRIGGER_TEST_REMINDER") {
    triggerHourlyNotification().then(() => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (request.type === "OPEN_REMINDER_POPUP") {
    openReminderPopup();
    sendResponse({ success: true });
    return true;
  }

  if (request.type === "CLEAR_BADGE") {
    chrome.action.setBadgeText({ text: "" });
    chrome.storage.local.set({ hasPendingPrompt: false });
    sendResponse({ success: true });
    return true;
  }

  if (request.type === "UPDATE_DAILY_SUMMARY_SCHEDULE") {
    chrome.storage.local.set({ dailySummarySchedule: request.schedule }, async () => {
      await setupDailySummaryAlarm();
      sendResponse({ success: true });
    });
    return true;
  }

  if (request.type === "TEST_DAILY_SUMMARY_POPUP") {
    triggerDailySummaryPopup().then(() => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (request.type === "SNOOZE_DAILY_SUMMARY") {
    const mins = parseInt(request.minutes, 10) || 15;
    chrome.alarms.create(DAILY_SUMMARY_SNOOZE_ALARM, { delayInMinutes: mins });
    sendResponse({ success: true });
    return true;
  }
});

