(() => {
  "use strict";
  const desktop = window.worldCallDesktop;
  const overlayMode = new URLSearchParams(window.location.search).get("wcDesktopOverlay") === "1";

  function addDesktopSetting() {
    const profile = document.querySelector('.wc-category-page[data-category="profile"]');
    if (!profile || document.getElementById("wcDesktopGameOverlaySetting")) return;

    const card = document.createElement("section");
    card.id = "wcDesktopGameOverlaySetting";
    card.className = "wc-desktop-setting-card";
    card.innerHTML =
      '<div class="wc-desktop-setting-copy"><span class="eyebrow">WINDOWS DESKTOP COMPANION</span>' +
      '<h2>Game sidebar overlay</h2>' +
      '<p>When a game or full-screen app opens, WorldCall can ask whether to show a small floating bubble. Click the bubble for quick calls, group voice and gaming tools.</p>' +
      '<small id="wcDesktopSettingStatus" role="status">Checking desktop companion…</small></div>' +
      '<label class="wc-desktop-setting-switch"><input id="wcDesktopOverlayEnabled" type="checkbox"><span></span><b>Enable game overlay</b></label>' +
      '<a class="wc-desktop-setting-download" href="https://github.com/AJIHAAN1202/worldcall/releases/latest/download/WorldCall-Setup.exe">↓ Download WorldCall Desktop for Windows</a>';
    profile.append(card);

    const toggle = card.querySelector("#wcDesktopOverlayEnabled");
    const status = card.querySelector("#wcDesktopSettingStatus");

    if (!desktop || desktop.platform !== "win32") {
      toggle.disabled = true;
      status.textContent = "Install and open WorldCall Desktop on Windows to detect games and show a system-wide floating bubble. A browser/PWA alone cannot monitor other PC apps.";
      return;
    }

    desktop.getSettings().then(saved => {
      toggle.checked = saved?.gameOverlayEnabled !== false;
      status.textContent = toggle.checked
        ? "Enabled. The companion checks the foreground app locally on this PC."
        : "Disabled. Game detection and the floating bubble are off.";
    }).catch(() => {
      toggle.disabled = true;
      status.textContent = "Could not read desktop settings. Restart WorldCall Desktop and try again.";
    });

    toggle.addEventListener("change", async () => {
      toggle.disabled = true;
      try {
        const result = await desktop.setSettings({ gameOverlayEnabled: toggle.checked });
        if (!result?.ok) throw new Error(result?.error || "Setting could not be saved.");
        toggle.checked = result.settings.gameOverlayEnabled;
        status.textContent = toggle.checked
          ? "Enabled. A prompt will appear when a game is detected."
          : "Disabled. Game detection and the floating bubble are off.";
      } catch (error) {
        toggle.checked = !toggle.checked;
        status.textContent = error.message || "Setting could not be saved.";
      } finally {
        toggle.disabled = false;
      }
    });
  }

  addDesktopSetting();
  if (!desktop || desktop.platform !== "win32" || !overlayMode) return;

  document.body.classList.add("wc-desktop-overlay-mode");
  const root = document.createElement("div");
  root.id = "wcDesktopOverlayRoot";
  root.innerHTML =
    '<button id="wcDesktopBubble" type="button" aria-label="Open WorldCall gaming sidebar" title="Open WorldCall">' +
      '<span class="wc-desktop-bubble-mark">W</span><i>✦</i><span class="wc-desktop-bubble-pulse"></span>' +
    '</button>' +
    '<aside id="wcDesktopDrawer" class="wc-desktop-drawer" aria-label="WorldCall gaming sidebar" hidden>' +
      '<header class="wc-desktop-drawer-head">' +
        '<div class="wc-desktop-drag"><span class="wc-desktop-brand">W<span>✦</span></span><div><b>WORLDCALL</b><small>GAME SIDEBAR</small></div></div>' +
        '<div class="wc-desktop-head-actions"><button id="wcDesktopCollapse" type="button" title="Collapse">—</button><button id="wcDesktopHide" type="button" title="Hide bubble">×</button></div>' +
      '</header>' +
      '<div class="wc-desktop-live"><span class="wc-desktop-live-dot"></span><span id="wcDesktopStatus">Connecting to WorldCall…</span></div>' +
      '<section class="wc-desktop-section">' +
        '<div class="wc-desktop-section-head"><b>QUICK CALL</b><small>PERSONAL</small></div>' +
        '<div class="wc-desktop-input-row"><input id="wcDesktopCallId" inputmode="numeric" maxlength="8" placeholder="Friend 8-digit ID" aria-label="Friend WorldCall ID"><button id="wcDesktopCall" type="button">Call ↗</button></div>' +
      '</section>' +
      '<section class="wc-desktop-section">' +
        '<div class="wc-desktop-section-head"><b>GROUP / PARTY VOICE</b><small>UP TO 4 IN VOICE</small></div>' +
        '<div class="wc-desktop-input-row"><select id="wcDesktopRoomType" aria-label="Room type"><option value="group">Group</option><option value="party">Gaming party</option></select><input id="wcDesktopRoomId" inputmode="numeric" maxlength="18" placeholder="Group or party ID" aria-label="Group or party ID"></div>' +
        '<button id="wcDesktopJoinVoice" class="wc-desktop-wide" type="button">Join voice room ↗</button>' +
      '</section>' +
      '<section class="wc-desktop-section">' +
        '<div class="wc-desktop-section-head"><b>IN-CALL CONTROLS</b><small>WHEN CONNECTED</small></div>' +
        '<div class="wc-desktop-control-grid">' +
          '<button id="wcDesktopMute" type="button">🎙 Mute</button>' +
          '<button id="wcDesktopCamera" type="button">▣ Camera</button>' +
          '<button id="wcDesktopShare" type="button">▧ Share screen</button>' +
          '<button id="wcDesktopHangup" type="button" class="wc-desktop-end">End call</button>' +
        '</div>' +
      '</section>' +
      '<section class="wc-desktop-section">' +
        '<div class="wc-desktop-section-head"><b>GAMING SHORTCUTS</b><small>ONE CLICK</small></div>' +
        '<div class="wc-desktop-shortcuts">' +
          '<button id="wcDesktopGaming" type="button">🎮 Gaming</button>' +
          '<button id="wcDesktopTimer" type="button">◷ Timer</button>' +
          '<button id="wcDesktopFx" type="button">✧ VULCAN FX</button>' +
          '<button id="wcDesktopChats" type="button">✉ Messages</button>' +
        '</div>' +
      '</section>' +
      '<footer class="wc-desktop-drawer-foot"><button id="wcDesktopOpenFull" type="button">Open full WorldCall ↗</button><small>WorldCall stays on top while your game is open.</small></footer>' +
    '</aside>';
  document.body.append(root);

  const bubble = root.querySelector("#wcDesktopBubble");
  const drawer = root.querySelector("#wcDesktopDrawer");
  const status = root.querySelector("#wcDesktopStatus");
  const callInput = root.querySelector("#wcDesktopCallId");
  const roomInput = root.querySelector("#wcDesktopRoomId");

  function setExpanded(expanded) {
    drawer.hidden = !expanded;
    bubble.hidden = expanded;
    document.body.classList.toggle("wc-desktop-overlay-expanded", expanded);
    desktop.setOverlayExpanded(expanded);
  }

  function setStatus(message) {
    status.textContent = message;
  }

  function signedIn() {
    const app = document.getElementById("app");
    return Boolean(app && !app.classList.contains("hidden"));
  }

  function callFriend() {
    const number = callInput.value.trim();
    if (!/^\d{8}$/.test(number)) {
      setStatus("Enter your friend’s 8-digit WorldCall ID.");
      callInput.focus();
      return;
    }
    if (!signedIn()) {
      setStatus("Sign in to WorldCall first.");
      return;
    }
    const dial = document.getElementById("dial");
    const call = document.getElementById("call");
    if (!dial || !call) return setStatus("The call controls are not ready. Open full WorldCall.");
    dial.value = number;
    call.click();
    setStatus("Calling " + number + "…");
  }

  function joinVoice() {
    const id = roomInput.value.trim();
    if (!/^[1-9][0-9]{0,17}$/.test(id)) {
      setStatus("Enter a valid group or party ID.");
      roomInput.focus();
      return;
    }
    if (!signedIn()) {
      setStatus("Sign in to WorldCall first.");
      return;
    }
    const groupId = root.querySelector("#wcDesktopRoomType").value === "party" ? "party:" + id : id;
    const input = document.getElementById("groupCallId");
    const join = document.getElementById("groupCallJoin");
    if (!input || !join) return setStatus("Group voice controls are not ready. Open full WorldCall.");
    input.value = groupId;
    join.click();
    setStatus("Joining voice room…");
  }

  function groupCallActive() {
    const panel = document.getElementById("groupCallActivePanel");
    return Boolean(panel && !panel.classList.contains("hidden"));
  }

  function clickControl(id, fallbackMessage) {
    const control = document.getElementById(id);
    if (!control || control.disabled) {
      setStatus(fallbackMessage);
      return;
    }
    control.click();
  }

  bubble.addEventListener("click", () => setExpanded(true));
  root.querySelector("#wcDesktopCollapse").addEventListener("click", () => setExpanded(false));
  root.querySelector("#wcDesktopHide").addEventListener("click", () => desktop.hideOverlay());
  root.querySelector("#wcDesktopCall").addEventListener("click", callFriend);
  callInput.addEventListener("keydown", event => { if (event.key === "Enter") callFriend(); });
  root.querySelector("#wcDesktopJoinVoice").addEventListener("click", joinVoice);
  roomInput.addEventListener("keydown", event => { if (event.key === "Enter") joinVoice(); });

  root.querySelector("#wcDesktopMute").addEventListener("click", () => {
    if (groupCallActive()) clickControl("groupCallMute", "Join a group voice room first.");
    else clickControl("mute", "Join a personal call first.");
  });
  root.querySelector("#wcDesktopCamera").addEventListener("click", () => {
    if (groupCallActive()) clickControl("groupCallCamera", "Join a group voice room first.");
    else clickControl("toggleVideo", "Join a personal call first.");
  });
  root.querySelector("#wcDesktopShare").addEventListener("click", () => {
    if (groupCallActive()) {
      setStatus("Screen sharing is available in a personal meeting. Group voice camera controls are available above.");
      return;
    }
    clickControl("shareScreen", "Join a personal call before sharing.");
  });
  root.querySelector("#wcDesktopHangup").addEventListener("click", () => {
    if (groupCallActive()) clickControl("groupCallLeave", "No group voice room is active.");
    else clickControl("hangup", "No personal call is active.");
  });

  root.querySelector("#wcDesktopGaming").addEventListener("click", () => {
    document.querySelector('.wc-world-tab[data-world="gaming"]')?.click();
    document.querySelector('.wc-game-navigation [data-category="overview"]')?.click();
    setStatus("Gaming workspace opened in the sidebar window.");
  });
  root.querySelector("#wcDesktopTimer").addEventListener("click", () => {
    document.querySelector('.wc-world-tab[data-world="gaming"]')?.click();
    document.querySelector('.wc-game-navigation [data-category="timer"]')?.click();
    setStatus("Gaming timer opened.");
  });
  root.querySelector("#wcDesktopFx").addEventListener("click", () => {
    document.querySelector('.wc-world-tab[data-world="gaming"]')?.click();
    document.querySelector('.wc-game-navigation [data-category="fx"]')?.click();
    setStatus("VULCAN FX opened.");
  });
  root.querySelector("#wcDesktopChats").addEventListener("click", () => {
    document.querySelector('.wc-world-tab[data-world="personal"]')?.click();
    document.querySelector('.wc-nav-menu [data-category="messages"]')?.click();
    setStatus("Messages opened.");
  });
  root.querySelector("#wcDesktopOpenFull").addEventListener("click", () => desktop.openMain());

  function refreshLiveState() {
    const callState = document.getElementById("callState");
    const groupStatus = document.getElementById("groupCallStatus");
    const groupBadge = document.getElementById("groupCallBadge");
    const activeGroup = groupCallActive();
    const callButton = document.getElementById("mute");
    const connected = Boolean(callButton && !callButton.disabled) || activeGroup;
    const hint = activeGroup ? (groupBadge?.textContent || groupStatus?.textContent || "Group voice active") : (callState?.textContent || "Ready for your next game.");
    setStatus(String(hint).slice(0, 90));
    root.querySelector("#wcDesktopMute").disabled = !connected;
    root.querySelector("#wcDesktopCamera").disabled = !connected;
    root.querySelector("#wcDesktopShare").disabled = !connected || activeGroup;
    root.querySelector("#wcDesktopHangup").disabled = !connected;
    if (activeGroup) {
      root.querySelector("#wcDesktopMute").textContent = document.getElementById("groupCallMute")?.textContent || "🎙 Mute";
      root.querySelector("#wcDesktopCamera").textContent = document.getElementById("groupCallCamera")?.textContent || "▣ Camera";
      root.querySelector("#wcDesktopHangup").textContent = "Leave voice";
    } else {
      root.querySelector("#wcDesktopMute").textContent = callButton?.textContent || "🎙 Mute";
      root.querySelector("#wcDesktopCamera").textContent = document.getElementById("toggleVideo")?.textContent || "▣ Camera";
      root.querySelector("#wcDesktopHangup").textContent = "End call";
    }
  }

  const observer = new MutationObserver(refreshLiveState);
  ["callState", "mute", "toggleVideo", "hangup", "groupCallStatus", "groupCallActivePanel", "groupCallMute", "groupCallCamera"].forEach(id => {
    const node = document.getElementById(id);
    if (node) observer.observe(node, { attributes: true, childList: true, characterData: true, subtree: true });
  });
  window.setInterval(refreshLiveState, 1200);
  refreshLiveState();
  setExpanded(false);
})();
