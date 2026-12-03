const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { app, BrowserWindow } = require("electron");
const ts = require("typescript");

const helper = path.join(__dirname, "../src/utils/serverSelectButton.ts");
const { outputText } = ts.transpileModule(fs.readFileSync(helper, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
});
const sandbox = { exports: {} };
vm.runInNewContext(outputText, sandbox);
const { worldServerSelectScript } = sandbox.exports;

async function run() {
  await app.whenReady();
  const win = new BrowserWindow({ show: false });
  const execute = (script) => win.webContents.executeJavaScript(script);
  // Foundry v13/v14 render an access section within the Settings tab.
  const settings = '<section class="access flexcol"><button data-action="openApp" data-app="logout">Log Out</button><button data-app="setup">Setup</button></section>';
  const contents = '<section id="settings" data-tab="settings">' + settings + "</section>";
  const boot = `
    globalThis.returnCalls = 0;
    globalThis.api = { returnToServerSelect: () => ++globalThis.returnCalls };
    globalThis.mountRenderHook = () => {
      globalThis.Hooks = { on: (name, callback) => {
        if (name === "renderSettings") globalThis.renderSettings = callback;
      }};
    };
    void 0;
  `;
  const count = () => execute('document.querySelectorAll("[data-ve-server-select]").length');
  try {
    await win.loadURL("data:text/html," + encodeURIComponent(contents));
    await execute(boot + " mountRenderHook();");
    await execute(worldServerSelectScript);
    assert.equal(await count(), 1, "An already-rendered Settings tab gets the button");
    assert.deepEqual(await execute(`(() => {
      const button = document.querySelector("[data-ve-server-select]");
      return [button.textContent.trim(), button.previousElementSibling.dataset.app];
    })()`), ["Return to Server Select", "logout"]);
    await execute('document.querySelector("[data-ve-server-select]").click()');
    assert.equal(await execute("returnCalls"), 1, "The button uses VE's existing return action");
    await execute(`
      const sidebar = document.getElementById("settings");
      renderSettings({}, sidebar);
    `);
    assert.equal(await count(), 1, "Repeated render hooks do not duplicate the button");
    await execute(`
      document.getElementById("settings").innerHTML = ${JSON.stringify(settings)};
      renderSettings({}, document.getElementById("settings"));
    `);
    assert.equal(await count(), 1, "A Settings redraw restores the button");

    await win.loadURL("data:text/html,<main></main>");
    await execute(boot);
    await execute(worldServerSelectScript);
    await execute(`
      mountRenderHook();
      new Promise((resolve, reject) => {
        const deadline = performance.now() + 3000;
        const waitForHook = () => {
          if (globalThis.renderSettings) {
            document.querySelector("main").innerHTML =
              '<section id="settings"><section id="settings-access"><button data-action="logout">Log Out</button></section></section>';
            renderSettings({}, [document.getElementById("settings")]);
            resolve();
          } else if (performance.now() >= deadline) reject(new Error("Settings hook unavailable"));
          else setTimeout(waitForHook, 25);
        };
        waitForHook();
      });
    `);
    assert.equal(await count(), 1, "Late Hooks and legacy Settings markup work");
    console.log("PASS Return to Server Select on rendered, redrawn and legacy Settings tabs");
  } finally {
    win.destroy();
  }
}

run().then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
