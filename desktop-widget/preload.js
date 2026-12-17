const { ipcRenderer } = require("electron");

const EXTENSION_BASE_URL = ipcRenderer.sendSync("desktop:get-extension-base-url");

// Expose Desktop Widget / Panel IPC controls for shell & floating icon
window.teampulseDesktop = {
  togglePanel: () => ipcRenderer.send("desktop:toggle-panel"),
  openPanel: (tabId) => ipcRenderer.send("desktop:open-panel", tabId),
  closePanel: () => ipcRenderer.send("desktop:close-panel"),
  minimizePanel: () => ipcRenderer.send("desktop:minimize-panel"),
  toggleWidgetVisibility: () => ipcRenderer.send("desktop:toggle-widget-visibility"),
  dragWidgetStart: () => ipcRenderer.send("desktop:widget-drag-start"),
  dragWidgetMove: () => ipcRenderer.send("desktop:widget-drag-move"),
  dragWidgetEnd: () => ipcRenderer.send("desktop:widget-drag-end"),
  showWidgetContextMenu: () => ipcRenderer.send("desktop:widget-context-menu"),
  onBadgeUpdate: (cb) => ipcRenderer.on("desktop:badge-update", (_e, data) => cb(data)),
  onDockSideChange: (cb) => ipcRenderer.on("desktop:dock-side", (_e, side) => cb(side)),
  onWidgetSizeChange: (cb) => ipcRenderer.on("desktop:widget-size", (_e, size) => cb(size)),
  onSwitchTab: (cb) => ipcRenderer.on("desktop:switch-tab", (_e, tabId) => cb(tabId)),
  sendRuntimeMessage: (msg) => ipcRenderer.invoke("chrome:runtime-message", msg)
};

// Chrome Extension API shim for popup.js, reminder.js, daily-summary.js, github.js
if (!window.chrome) {
  window.chrome = {};
}

window.chrome.storage = {
  local: {
    get(keys, callback) {
      const promise = ipcRenderer.invoke("chrome:storage-get", keys);
      if (typeof callback === "function") {
        promise.then((res) => callback(res)).catch(() => callback({}));
        return;
      }
      return promise;
    },
    set(items, callback) {
      const promise = ipcRenderer.invoke("chrome:storage-set", items);
      if (typeof callback === "function") {
        promise.then(() => callback()).catch(() => callback());
        return;
      }
      return promise;
    },
    remove(keys, callback) {
      const promise = ipcRenderer.invoke("chrome:storage-remove", keys);
      if (typeof callback === "function") {
        promise.then(() => callback()).catch(() => callback());
        return;
      }
      return promise;
    }
  }
};

window.chrome.runtime = {
  lastError: null,
  getURL(relPath) {
    const clean = String(relPath || "").replace(/^\/+/, "");
    return `${EXTENSION_BASE_URL}/${clean}`;
  },
  sendMessage(message, callback) {
    const promise = ipcRenderer.invoke("chrome:runtime-message", message);
    if (typeof callback === "function") {
      promise.then((res) => callback(res)).catch(() => callback(undefined));
      return;
    }
    return promise;
  },
  onMessage: {
    addListener() {}
  }
};

window.chrome.tabs = {
  create(opts) {
    if (opts && opts.url) {
      ipcRenderer.send("chrome:open-external-or-popup", opts.url);
    }
  }
};
