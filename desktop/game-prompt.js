(() => {
  const params = new URLSearchParams(location.search);
  const name = params.get("name") || "Game";
  const title = params.get("title") || "";
  document.getElementById("gameName").textContent = title ? name + " · " + title : name;
  document.getElementById("open").addEventListener("click", () => window.worldCallDesktopPrompt?.respond("open"));
  document.getElementById("later").addEventListener("click", () => window.worldCallDesktopPrompt?.respond("later"));
  document.getElementById("ignore").addEventListener("click", () => window.worldCallDesktopPrompt?.respond("ignore"));
})();
