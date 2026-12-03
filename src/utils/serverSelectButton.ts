// Attach in the loaded world. Settings may already exist or render later, and
// Foundry can replace the sidebar markup each time it refreshes the tab.
export const worldServerSelectScript = `(() => {
  const accessSelector = "section.access, #settings-access";

  function addButton(settings) {
    const access = settings?.querySelector(accessSelector);
    if (!access || access.querySelector("[data-ve-server-select]")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.veServerSelect = "";
    const icon = document.createElement("i");
    icon.className = "fa-solid fa-server";
    icon.setAttribute("aria-hidden", "true");
    button.append(icon, " Return to Server Select");
    button.addEventListener("click", () => window.api.returnToServerSelect());
    const logout = access.querySelector('[data-app="logout"], [data-action="logout"]');
    if (logout) logout.after(button);
    else access.append(button);
  }

  function addToRenderedSettings() {
    for (const settings of document.querySelectorAll(
      "#settings, [data-tab='settings'], #settings-popout"
    )) {
      addButton(settings);
    }
  }

  function installRenderHook() {
    const hooks = globalThis.Hooks;
    if (typeof hooks?.on !== "function") return false;
    // Older Foundry versions pass a jQuery collection to the same hook.
    hooks.on("renderSettings", (_app, html) => addButton(html?.[0] ?? html));
    addToRenderedSettings();
    return true;
  }

  if (!installRenderHook()) {
    addToRenderedSettings();
    const interval = setInterval(() => {
      if (installRenderHook()) {
        clearInterval(interval);
        clearTimeout(timeout);
      }
    }, 100);
    const timeout = setTimeout(() => clearInterval(interval), 30000);
  }
})()`;
