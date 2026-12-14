const { app, BrowserWindow, Tray, Menu, ipcMain, screen, shell, nativeImage } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const APP_URL = "https://worldcall.onrender.com";
const APP_ORIGIN = new URL(APP_URL).origin;
const SETTINGS_FILE = path.join(app.getPath("userData"), "desktop-settings.json");

const DEFAULT_SETTINGS = {
  gameOverlayEnabled: true,
  ignoredGameNames: []
};

let settings = { ...DEFAULT_SETTINGS };
let mainWindow = null;
let overlayWindow = null;
let promptWindow = null;
let tray = null;
let monitorProcess = null;
let monitorBuffer = "";
let quitting = false;
const promptedPids = new Set();

function readSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    return {
      gameOverlayEnabled: saved.gameOverlayEnabled !== false,
      ignoredGameNames: Array.isArray(saved.ignoredGameNames)
        ? saved.ignoredGameNames.filter(value => typeof value === "string").slice(0, 100)
        : []
    };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettings() {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    const temp = SETTINGS_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(settings, null, 2), "utf8");
    fs.renameSync(temp, SETTINGS_FILE);
  } catch (error) {
    console.error("WorldCall desktop settings could not be saved:", error.message);
  }
}

function publicSettings() {
  return { gameOverlayEnabled: settings.gameOverlayEnabled };
}

function isWorldCallSender(event) {
  try {
    return new URL(event.senderFrame.url).origin === APP_ORIGIN;
  } catch (_) {
    return false;
  }
}

function isPromptSender(event) {
  return Boolean(promptWindow && event.sender.id === promptWindow.webContents.id);
}

function openMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function setWindowExternalNavigation(window) {
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") shell.openExternal(url);
    } catch (_) {}
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin !== APP_ORIGIN) {
        event.preventDefault();
        if (url.startsWith("https://")) shell.openExternal(url);
      }
    } catch (_) {
      event.preventDefault();
    }
  });
}

function createMainWindow() {
  const startHidden = process.argv.includes("--hidden");
  mainWindow = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 900,
    minHeight: 650,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#080d17",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });
  setWindowExternalNavigation(mainWindow);
  mainWindow.once("ready-to-show", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (startHidden) mainWindow.hide();
    else mainWindow.show();
  });
  mainWindow.on("close", event => {
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on("closed", () => { mainWindow = null; });
  mainWindow.loadURL(APP_URL).catch(error => {
    console.error("WorldCall could not be opened:", error.message);
  });
}

function displayForOverlay() {
  const point = screen.getCursorScreenPoint();
  return screen.getDisplayNearestPoint(point);
}

function collapsedBounds() {
  const work = displayForOverlay().workArea;
  const size = 86;
  return {
    x: Math.round(work.x + work.width - size - 14),
    y: Math.round(work.y + work.height * 0.56 - size / 2),
    width: size,
    height: size
  };
}

function expandedBounds() {
  const work = displayForOverlay().workArea;
  const width = Math.min(390, Math.max(330, work.width - 24));
  const height = Math.min(650, Math.max(480, work.height - 24));
  return {
    x: Math.round(work.x + work.width - width - 12),
    y: Math.round(work.y + work.height - height - 12),
    width,
    height
  };
}

function setOverlayExpanded(expanded) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  overlayWindow.setBounds(expanded ? expandedBounds() : collapsedBounds(), true);
  overlayWindow.setAlwaysOnTop(true, "screen-saver");
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWindow.showInactive();
}

function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.showInactive();
    setOverlayExpanded(false);
    return;
  }

  overlayWindow = new BrowserWindow({
    ...collapsedBounds(),
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false
    }
  });

  setWindowExternalNavigation(overlayWindow);
  overlayWindow.once("ready-to-show", () => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    overlayWindow.setAlwaysOnTop(true, "screen-saver");
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    overlayWindow.showInactive();
    setOverlayExpanded(false);
  });
  overlayWindow.on("closed", () => { overlayWindow = null; });
  overlayWindow.loadURL(APP_URL + "/?wcDesktopOverlay=1").catch(error => {
    console.error("WorldCall gaming overlay could not be opened:", error.message);
  });
}

function closeGamePrompt() {
  if (promptWindow && !promptWindow.isDestroyed()) promptWindow.close();
  promptWindow = null;
}

function respondToGamePrompt(choice) {
  const current = promptWindow && promptWindow.gameInfo;
  closeGamePrompt();
  if (!current) return;
  if (choice === "open") createOverlayWindow();
  if (choice === "ignore") {
    const name = String(current.name || "").toLowerCase();
    if (name && !settings.ignoredGameNames.includes(name)) {
      settings.ignoredGameNames.push(name);
      settings.ignoredGameNames = settings.ignoredGameNames.slice(-100);
      writeSettings();
    }
  }
}

function showGamePrompt(info) {
  if (promptWindow && !promptWindow.isDestroyed()) return;
  promptWindow = new BrowserWindow({
    width: 370,
    height: 226,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  promptWindow.gameInfo = info;
  promptWindow.once("ready-to-show", () => {
    if (!promptWindow || promptWindow.isDestroyed()) return;
    const work = displayForOverlay().workArea;
    promptWindow.setPosition(
      Math.round(work.x + work.width - 386),
      Math.round(work.y + 22),
      false
    );
    promptWindow.setAlwaysOnTop(true, "screen-saver");
    promptWindow.show();
  });
  promptWindow.on("closed", () => { promptWindow = null; });
  promptWindow.loadFile(path.join(__dirname, "game-prompt.html"), {
    query: {
      name: String(info.name || "Game").slice(0, 80),
      title: String(info.title || "").slice(0, 120)
    }
  });
}

const excludedProcesses = new Set([
  "explorer", "dwm", "taskmgr", "searchhost", "startmenuexperiencehost",
  "applicationframehost", "systemsettings", "powershell", "pwsh", "cmd",
  "conhost", "worldcall", "electron", "chrome", "msedge", "opera",
  "firefox", "brave", "vivaldi", "discord", "teams", "slack", "zoom",
  "obs64", "devenv", "code", "notepad", "notepad++", "calculator",
  "winword", "excel", "powerpnt", "wmplayer", "vlc", "spotify",
  "telegram", "whatsapp", "radeonsoftware", "nvidia"
]);

const gameNameHints = /(game|valorant|counter.?strike|\bcs2\b|\bcsgo\b|dota|league.?of.?legends|fortnite|grand.?theft|\bgta\b|red.?dead|minecraft|apex.?legends|overwatch|rocket.?league|rainbow.?six|destiny|forza|pubg|elden.?ring|cyberpunk|helldivers|roblox|warframe|palworld|terraria|dayz|tarkov|assassin.?s.?creed|witcher|starfield|f1.?[0-9]*|ea.?sports.?fc|fifa)/i;

function isGameWindow(info) {
  const name = String(info.name || "").toLowerCase();
  const title = String(info.title || "");
  if (!name || excludedProcesses.has(name)) return false;
  if (settings.ignoredGameNames.includes(name)) return false;

  const width = Math.max(0, Number(info.right) - Number(info.left));
  const height = Math.max(0, Number(info.bottom) - Number(info.top));
  const screenWidth = Math.max(1, Number(info.screenWidth) || 1);
  const screenHeight = Math.max(1, Number(info.screenHeight) || 1);
  const fullscreen = width >= screenWidth * 0.88 && height >= screenHeight * 0.80;
  const namedGame = gameNameHints.test(name + " " + title);
  return fullscreen || namedGame;
}

function handleForegroundRecord(line) {
  if (!settings.gameOverlayEnabled || process.platform !== "win32") return;
  const fields = line.split("|");
  if (fields.length < 9) return;
  const info = {
    pid: Number(fields[0]),
    name: Buffer.from(fields[1], "base64").toString("utf8"),
    title: Buffer.from(fields[2], "base64").toString("utf8"),
    left: Number(fields[3]),
    top: Number(fields[4]),
    right: Number(fields[5]),
    bottom: Number(fields[6]),
    screenWidth: Number(fields[7]),
    screenHeight: Number(fields[8])
  };
  if (!Number.isSafeInteger(info.pid) || !isGameWindow(info)) return;
  if (promptedPids.has(info.pid)) return;
  promptedPids.add(info.pid);
  if (promptedPids.size > 500) promptedPids.clear();
  if (overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible()) return;
  showGamePrompt(info);
}

const powershellMonitor = [
  "Add-Type -TypeDefinition @'",
  "using System;",
  "using System.Diagnostics;",
  "using System.Runtime.InteropServices;",
  "using System.Text;",
  "public static class WCForegroundWindow {",
  "  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }",
  "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
  "  [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);",
  "  [DllImport(\"user32.dll\")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);",
  "  [DllImport(\"user32.dll\")] public static extern int GetSystemMetrics(int index);",
  "  public static string Read() {",
  "    IntPtr handle = GetForegroundWindow(); if (handle == IntPtr.Zero) return null;",
  "    uint id; GetWindowThreadProcessId(handle, out id);",
  "    try { using (Process p = Process.GetProcessById((int)id)) {",
  "      RECT r; if (!GetWindowRect(handle, out r)) return null;",
  "      string n = Convert.ToBase64String(Encoding.UTF8.GetBytes(p.ProcessName ?? \"\"));",
  "      string t = Convert.ToBase64String(Encoding.UTF8.GetBytes(p.MainWindowTitle ?? \"\"));",
  "      return String.Join(\"|\", id.ToString(), n, t, r.Left.ToString(), r.Top.ToString(), r.Right.ToString(), r.Bottom.ToString(), GetSystemMetrics(0).ToString(), GetSystemMetrics(1).ToString());",
  "    } } catch { return null; }",
  "  }",
  "}",
  "'@ -ErrorAction SilentlyContinue",
  "while ($true) {",
  "  try { $line = [WCForegroundWindow]::Read(); if ($line) { [Console]::WriteLine($line); [Console]::Out.Flush() } } catch {}",
  "  Start-Sleep -Milliseconds 1000",
  "}"
].join("\r\n");

function stopGameMonitor() {
  if (monitorProcess) {
    try { monitorProcess.kill(); } catch (_) {}
    monitorProcess = null;
  }
  monitorBuffer = "";
}

function startGameMonitor() {
  if (process.platform !== "win32" || !settings.gameOverlayEnabled || monitorProcess) return;
  try {
    monitorProcess = spawn("powershell.exe", [
      "-NoLogo", "-NoProfile", "-NonInteractive",
      "-ExecutionPolicy", "Bypass", "-Command", powershellMonitor
    ], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    monitorProcess.stdout.on("data", chunk => {
      monitorBuffer += chunk.toString("utf8");
      const lines = monitorBuffer.split(/\r?\n/);
      monitorBuffer = lines.pop() || "";
      for (const line of lines) if (line.trim()) handleForegroundRecord(line.trim());
    });
    monitorProcess.on("error", error => {
      console.error("WorldCall game detection could not start:", error.message);
      monitorProcess = null;
    });
    monitorProcess.on("exit", () => { monitorProcess = null; });
  } catch (error) {
    monitorProcess = null;
    console.error("WorldCall game detection error:", error.message);
  }
}

function updateOverlaySetting(enabled) {
  settings.gameOverlayEnabled = enabled === true;
  writeSettings();
  if (settings.gameOverlayEnabled) startGameMonitor();
  else {
    stopGameMonitor();
    closeGamePrompt();
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.hide();
  }
  return publicSettings();
}

function createTray() {
  try {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="10" fill="#6553bb"/><path d="M7 24V8h4l5 7 5-7h4v16h-4V14l-5 7-5-7v10z" fill="#fff"/></svg>';
    const icon = nativeImage.createFromDataURL("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
    tray = new Tray(icon);
    tray.setToolTip("WorldCall Desktop");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open WorldCall", click: openMainWindow },
      { label: "Show gaming bubble", click: createOverlayWindow },
      { type: "separator" },
      { label: "Quit WorldCall Desktop", click: () => { quitting = true; app.quit(); } }
    ]));
    tray.on("double-click", openMainWindow);
  } catch (error) {
    console.warn("WorldCall tray icon is unavailable:", error.message);
  }
}

ipcMain.handle("wc:get-settings", event => {
  if (!isWorldCallSender(event)) return { gameOverlayEnabled: false };
  return publicSettings();
});

ipcMain.handle("wc:set-settings", (event, patch = {}) => {
  if (!isWorldCallSender(event)) return { ok: false, error: "Not authorised." };
  if (typeof patch.gameOverlayEnabled === "boolean") {
    return { ok: true, settings: updateOverlaySetting(patch.gameOverlayEnabled) };
  }
  return { ok: false, error: "No supported setting was supplied." };
});

ipcMain.on("wc:overlay-size", (event, expanded) => {
  if (!overlayWindow || event.sender.id !== overlayWindow.webContents.id) return;
  setOverlayExpanded(expanded === true);
});

ipcMain.on("wc:hide-overlay", event => {
  if (!overlayWindow || event.sender.id !== overlayWindow.webContents.id) return;
  overlayWindow.hide();
});

ipcMain.on("wc:open-main", event => {
  if (isWorldCallSender(event)) openMainWindow();
});

ipcMain.on("wc:game-prompt-response", (event, choice) => {
  if (!isPromptSender(event)) return;
  if (!["open", "later", "ignore"].includes(choice)) return;
  respondToGamePrompt(choice);
});

app.whenReady().then(() => {
  settings = readSettings();
  if (process.platform === "win32" && app.isPackaged) {
    try {
      app.setLoginItemSettings({
        openAtLogin: true,
        path: process.execPath,
        args: ["--hidden"]
      });
    } catch (error) {
      console.warn("WorldCall could not register Windows startup:", error.message);
    }
  }
  createMainWindow();
  createTray();
  startGameMonitor();
  app.on("activate", openMainWindow);
});

app.on("second-instance", openMainWindow);

app.on("before-quit", () => {
  quitting = true;
  stopGameMonitor();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && quitting) app.quit();
});
