import { BrowserWindow } from "electron";

const countdownSeconds = 10;
const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>Graphics recovery</title>
  <style>
    * { box-sizing: border-box }
    html, body { height: 100%; margin: 0 }
    body { background: #18252f; color: #eef4f7; font: 15px/1.45 system-ui, sans-serif; }
    main { height: 100%; padding: 24px; display: flex; flex-direction: column;
      justify-content: center; border: 1px solid #546673; overflow: auto }
    h1 { margin: 0 0 8px; font-size: 21px; line-height: 1.2 }
    p { margin: 0; color: #d6dfe5 }
    footer { margin-top: 20px; display: flex; align-items: center; justify-content: space-between; gap: 12px }
    strong { font-variant-numeric: tabular-nums; color: #a0e4f5 }
    button { font: inherit; color: inherit; background: #293946; border: 1px solid #7c919d;
      border-radius: 5px; padding: 5px 14px; cursor: pointer }
    button:focus-visible { outline: 2px solid #a0e4f5; outline-offset: 2px }
  </style>
</head>
<body>
  <main role="alertdialog" aria-modal="true" aria-labelledby="title" aria-describedby="reason countdown">
    <h1 id="title">The map stopped rendering</h1>
    <p id="reason">The graphics process crashed. VE Client will reload this world with OpenGL to restore the map.</p>
    <footer><span id="countdown">Reloading in <strong role="timer">${countdownSeconds} seconds</strong></span>
      <button type="button" autofocus>Cancel</button></footer>
  </main>
</body>
</html>`;

// Run the clock in the visible dialog. If its renderer fails, the game stays open.
const startCountdown = `new Promise(resolve => {
  const timer = document.querySelector('[role="timer"]');
  const deadline = performance.now() + ${countdownSeconds * 1000};
  const cancel = () => resolve(false);
  document.querySelector('button').addEventListener('click', cancel);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') cancel(); });
  function tick() {
    const remaining = deadline - performance.now();
    if (remaining <= 0) return resolve(true);
    const seconds = Math.ceil(remaining / 1000);
    timer.textContent = seconds + (seconds === 1 ? ' second' : ' seconds');
    setTimeout(tick, remaining - (seconds - 1) * 1000);
  }
  tick();
})`;

export function showGraphicsRestartCountdown(
  parent: BrowserWindow,
): Promise<boolean> {
  if (parent.isDestroyed()) return Promise.resolve(false);
  if (parent.isMinimized()) parent.restore();
  const bounds = parent.getContentBounds();
  const width = Math.min(460, bounds.width);
  const height = Math.min(206, bounds.height);
  const modal = new BrowserWindow({
    parent,
    modal: true,
    show: false,
    title: "Graphics recovery",
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: Math.round(bounds.y + (bounds.height - height) / 2),
    width,
    height,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    backgroundColor: "#18252f",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  modal.setMenu(null);
  return new Promise((resolve) => {
    let settled = false;
    function finish(shouldRestart: boolean) {
      if (settled) return;
      settled = true;
      clearTimeout(loadTimeout);
      parent.removeListener("closed", cancel);
      if (!parent.isDestroyed()) {
        parent.webContents.removeListener("did-start-navigation", onNavigation);
      }
      if (!modal.isDestroyed()) modal.destroy();
      resolve(shouldRestart);
    }
    const cancel = () => finish(false);
    const onNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) cancel();
    };
    const loadTimeout = setTimeout(cancel, 15000);
    parent.once("closed", cancel);
    parent.webContents.on("did-start-navigation", onNavigation);
    modal.once("closed", cancel);
    modal.once("unresponsive", cancel);
    modal.webContents.once("render-process-gone", cancel);
    modal.webContents.on("will-navigate", (event) => event.preventDefault());
    modal.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    modal.once("ready-to-show", () => {
      clearTimeout(loadTimeout);
      modal.show();
      void modal.webContents
        .executeJavaScript(startCountdown)
        .then((elapsed) => finish(elapsed === true), cancel);
    });
    void modal
      .loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
      .catch(cancel);
  });
}
