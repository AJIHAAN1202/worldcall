const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("worldCallDesktop", Object.freeze({
  isDesktop: true,
  platform: process.platform,
  getSettings: () => ipcRenderer.invoke("wc:get-settings"),
  setSettings: patch => ipcRenderer.invoke("wc:set-settings", patch),
  setOverlayExpanded: expanded => ipcRenderer.send("wc:overlay-size", expanded === true),
  hideOverlay: () => ipcRenderer.send("wc:hide-overlay"),
  openMain: () => ipcRenderer.send("wc:open-main")
}));

contextBridge.exposeInMainWorld("worldCallDesktopPrompt", Object.freeze({
  respond: choice => ipcRenderer.send("wc:game-prompt-response", choice)
}));
