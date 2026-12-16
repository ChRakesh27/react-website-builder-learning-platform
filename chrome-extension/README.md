# 🚀 TeamPulse AI — Hourly Team Updates & Universal AI Assistant Chrome Extension

**TeamPulse AI** is an intelligent Manifest V3 Chrome extension connected directly to your project's **Supabase database** and **AI Engine (OpenRouter / OpenAI / Local)**.

---

## 🌟 What's New & Core Features

### 1. 🔔 Automatic Popup Window with Notification Sound
- **Automatic Pop-up**: Every 1 hour (or when testing), a dedicated standup popup window automatically opens in front of you.
- **Audible Chime Alert**: Plays a crisp, pleasant 3-tone notification chime (`D5 -> A5 -> D6`) via the Web Audio API and fallback `chime.wav`. You can test it anytime in the **Settings** tab with **"🔊 Test Chime Sound"**.
- **Desktop Notification**: Accompanied by a Chrome desktop notification with direct action buttons.

### 2. 👥 Person-by-Person Team Check-in
When the hourly popup opens, it prompts you for updates **for each team person**:
- **Step-by-Step Member Cards**:
  1. `rakesh` (web)
  2. `Pooja` (Developer)
  3. `Anshul` (Web developer)
  4. `Manasvi` (Web developer)
  5. `Maneesha` (web developer)
  6. `khushbu` (Web developer)
  7. `Naresh` (app developer)
- **Fast Inputs**:
  - Select project (e.g. *Whatsapp Automation Social CRM*, *Firebases cleaner*, *Facebook app creations*, *Atloom*, *Ancient Sutra*, *weekly & Monthly Reports*).
  - Quick status pills: `✅ Completed`, `🔄 In Progress`, `👀 Review`, `⚠️ Blocked`.
  - Task description & Blocker input (auto-reveals when "Blocked" is selected).
  - **"Save & Next ➡️"**, **"Skip ⏭️"**, or switch to **"📋 Grid View"** to update all 7 members on one screen in under a minute!
- Can also be launched manually anytime from the **Log Update** tab via **"👥 Start Person-by-Person Check-in"**.

### 3. 🧠 Universal AI Agent with Conversation Memory
- **Reads Previous Messages**: The AI remembers earlier conversation turns so you can ask natural follow-up questions:
  - *"What is status of atloom project?"* ➡️ Answered!
  - *"What are task done and pending?"* ➡️ The AI knows you mean **Atloom** and answers with its task counts!
- **Keyboard Shortcuts**:
  - Press **`Enter`** to submit immediately.
  - Press **`Shift + Enter`** to insert a new line.
- **🧹 Clear Button**: Quick **Clear** button in the top filter bar resets the conversation anytime.

### 4. 📊 On-Demand Reports & Live Supabase Sync
- Connects to Supabase to read live members, projects, and tasks.
- Generates reports filtered by:
  - **Project** (e.g. *"Show report for Whatsapp Automation"*, *"Atloom status"*)
  - **Date Range (From / To)** (e.g. *"From 2026-11-20 to 2026-11-24"*, *"Today's updates"*)
  - **Weekly Summaries** with metrics (Total, Done, In Progress, Blockers)
- One-click **Copy to Clipboard**, **Download .MD**, and **Export CSV**.

---

### 5. 🐙 Dynamic GitHub Private Repo Work Summaries
- **Local Token Storage**: Open **Settings → GitHub Private Repo Access** and paste a GitHub Personal Access Token (classic `repo` scope or fine-grained `Contents: Read-only`). The token is stored **locally in `chrome.storage.local` only** and never synced to Supabase.
- **Project & Contributor Mapping**: In **Manage → Projects**, link each project to its private repository (`owner/repo` or GitHub URL) and optional branch (defaults to repository default branch). In **Manage → Employees**, set each contributor's **GitHub Username**.
  - Optional Supabase columns (if syncing across devices): `projects.github_repo` (`text`), `projects.github_branch` (`text`), `employees.github_username` (`text`). If not present in Supabase, mappings are automatically saved locally as a fallback.
- **Dynamic Date Queries & Deduplication**: Ask *"What did Rakesh work on today?"*, *"last 3 days"*, *"only from GitHub"*, or *"only manual updates"*. By default, GitHub commits and manual updates are combined into a single deduplicated summary per project.

---

## 🛠️ How to Reload & Test in Google Chrome

1. In Google Chrome, go to:
   ```
   chrome://extensions
   ```
2. Enable **Developer mode** in the top right.
3. Find **TeamPulse AI** and click the **Reload icon (🔄)**.
4. Open the extension:
   - Click the **bell icon (🔔)** in the top right to instantly test the **automatic popup window + sound chime**!
   - In the chat, ask a question and follow up:
     ```
     what is status of atloom project
     what are task done and pending
     ```
     (Press **Enter** to send, or **Shift + Enter** for a new line).
