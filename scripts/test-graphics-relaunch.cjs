// On a Windows desktop, build VE and leave "yarn dev:renderer" running on
// localhost:5173. Run "yarn test:graphics:relaunch" from a second terminal.
// The supervisor stays alive across Electron's restart and hosts the fake world.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const electronPackage = require("electron");
const isElectronProcess = Boolean(process.versions.electron);
const app = isElectronProcess ? electronPackage.app : null;
const BrowserWindow = isElectronProcess ? electronPackage.BrowserWindow : null;

const root = path.resolve(__dirname, "..");
const runId = isElectronProcess ? process.env.VE_GRAPHICS_FIXTURE_RUN : crypto.randomUUID();
const cacheRoot = path.join(root, "node_modules", ".cache", "ve-graphics-recovery");
const fixtureRoot = path.resolve(cacheRoot, String(runId ?? ""));
const profileRoot = path.join(fixtureRoot, "profile");
const sessionRoot = path.join(fixtureRoot, "session");
const tempRoot = path.join(fixtureRoot, "temp");
const statePath = path.join(fixtureRoot, "state.json");
const requestLogPath = path.join(fixtureRoot, "requests.jsonl");
const childStdoutPath = path.join(fixtureRoot, "electron.stdout.log");
const childStderrPath = path.join(fixtureRoot, "electron.stderr.log");
const fixtureGameId = "ve-graphics-fixture";
const fixtureServerName = "VE Graphics Recovery Fixture";
const fixtureWorldId = "fixture-world";
const fixtureWorldName = "Fixture World";
const fixturePhase = process.env.VE_GRAPHICS_FIXTURE_PHASE ?? "recovery";
const isRestoredProcess = isElectronProcess && Boolean(app.commandLine.getSwitchValue("ve-graphics-recovery"));
const windowShownAt = new WeakMap();
const startupArgs = process.argv.slice(1);
const mainEntry = path.join(root, ".vite", "build", "main.js");

function ensureInsideRoot(candidate) {
  const resolved = path.resolve(candidate);
  const relative = path.relative(root, resolved);
  assert.ok(relative && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative),
    `Fixture path must stay inside the project: ${resolved}`);
  return resolved;
}

function assertFixtureCacheBoundary() {
  const resolvedCache = fs.realpathSync(cacheRoot);
  const resolvedFixture = fs.realpathSync(fixtureRoot);
  ensureInsideRoot(resolvedCache);
  ensureInsideRoot(resolvedFixture);
  assert.equal(path.dirname(resolvedFixture), resolvedCache,
    "fixture run resolves to one direct child of the real project-local cache root");
  assert.equal(path.basename(resolvedFixture), runId);
}

if (isElectronProcess) {
  assert.match(String(runId), /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    "Electron child accepts only a UUID run identifier");
  assert.equal(path.dirname(fixtureRoot), path.resolve(cacheRoot),
    "Electron child fixture path must be a direct child of the project-local cache root");
  for (const directory of [fixtureRoot, profileRoot, sessionRoot, tempRoot]) {
    fs.mkdirSync(ensureInsideRoot(directory), { recursive: true });
  }
  assertFixtureCacheBoundary();
  for (const variable of ["TEMP", "TMP", "TMPDIR"]) process.env[variable] = tempRoot;
  app.setPath("userData", profileRoot);
  app.setPath("sessionData", sessionRoot);
  app.setPath("temp", tempRoot);
  assert.equal(path.resolve(app.getPath("userData")), profileRoot);
  assert.equal(path.resolve(app.getPath("sessionData")), sessionRoot);
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { events: [] };
  }
}

function writeState(state) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function record(event, details = {}) {
  const state = readState();
  state.events.push({ event, at: new Date().toISOString(), pid: process.pid, ...details });
  state.lastEvent = event;
  writeState(state);
  console.log(`[graphics-fixture] ${event}${Object.keys(details).length ? ` ${JSON.stringify(details)}` : ""}`);
}

function appendRequest(request) {
  fs.appendFileSync(requestLogPath, `${JSON.stringify({
    at: new Date().toISOString(),
    method: request.method,
    url: request.url,
    destination: request.headers["sec-fetch-dest"] ?? "",
    cookie: request.headers.cookie ?? "",
    ...(request.url === "/api/status" ? { response: { active: true, world: fixtureWorldId } } : {}),
  })}\n`);
}

function seedProfile(port) {
  if (isRestoredProcess || fixturePhase === "remembered") return;
  const serverUrl = `http://127.0.0.1:${port}/game`;
  const data = {
    schemaVersion: 2,
    app: {
      games: [{ id: fixtureGameId, name: fixtureServerName, url: serverUrl, autoLoginEnabled: false }],
      automaticGraphicsRecovery: false,
      disableHardwareAcceleration: false,
      chromiumDiagnosticsEnabled: false,
      serverInfoEnabled: false,
    },
    theme: {},
    [fixtureGameId]: { user: "Fixture Player", password: [], adminPassword: [] },
  };
  fs.writeFileSync(path.join(profileRoot, "userData.json"), JSON.stringify(data, null, 2));
  record("profile-seeded", { serverUrl, gameId: fixtureGameId, autoLogin: false });
}

function fixtureHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Fixture World</title></head>
  <body><main id="fixture-world">VE graphics recovery fixture</main><script>
    const realCanvas = document.createElement('canvas');
    realCanvas.width = 64;
    realCanvas.height = 64;
    realCanvas.setAttribute('aria-label', 'Fixture Foundry canvas');
    realCanvas.style.cssText = 'position:fixed;top:0;right:0;width:64px;height:64px;z-index:1';
    document.body.append(realCanvas);
    const realGL = realCanvas.getContext('webgl2') || realCanvas.getContext('webgl');
    const rendererInfo = realGL?.getExtension('WEBGL_debug_renderer_info');
    globalThis.__veRealRenderer = realGL ? {
      renderer: realGL.getParameter(realGL.RENDERER),
      unmaskedRenderer: rendererInfo ? realGL.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL) : null,
      drawingBuffer: { width: realGL.drawingBufferWidth, height: realGL.drawingBufferHeight },
    } : null;
    let fixtureLost = false;
    const rendererGL = new Proxy(realGL, {
      get(target, property) {
        if (property === 'isContextLost') return () => fixtureLost;
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const listeners = new Set();
    const renderer = {
      gl: rendererGL,
      renderingToScreen: true,
      on(event, callback) { if (event === 'postrender') listeners.add(callback); },
      off(event, callback) { if (event === 'postrender') listeners.delete(callback); },
    };
    const stage = {};
    globalThis.canvas = {
      ready: true,
      scene: { id: ${JSON.stringify(fixtureWorldId)}, name: ${JSON.stringify(fixtureWorldName)} },
      stage,
      app: { stage, renderer },
    };
    globalThis.game = {
      ready: true,
      world: { id: ${JSON.stringify(fixtureWorldId)}, title: ${JSON.stringify(fixtureWorldName)} },
      settings: { get: () => false },
    };
    globalThis.__veRenderFrame = () => {
      if (!realGL || rendererGL.isContextLost()) return;
      realGL.viewport(0, 0, realCanvas.width, realCanvas.height);
      realGL.clearColor(0.12, 0.24, 0.36, 1);
      realGL.clear(realGL.COLOR_BUFFER_BIT);
      renderer.renderedFrames = (renderer.renderedFrames || 0) + 1;
      for (const callback of [...listeners]) callback();
    };
    // Chromium posts a frame after listeners register, like Foundry's Pixi app.
    const frameTimer = setInterval(() => globalThis.__veRenderFrame(), 100);
    globalThis.addEventListener('beforeunload', () => clearInterval(frameTimer));
    globalThis.__veLoseContext = () => { fixtureLost = true; };
    globalThis.__veRestoreContext = () => { fixtureLost = false; };
  </script></body></html>`;
}

function startServer(port = 0) {
  let issuedSessionCookie = false;
  const server = http.createServer((request, response) => {
    appendRequest(request);
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/game" || request.url === "/game/") {
      if (request.headers["sec-fetch-dest"] === "document" && !issuedSessionCookie) {
        issuedSessionCookie = true;
        response.setHeader("Set-Cookie", [
          "ve-fixture-persistent=selected-profile-session; Max-Age=3600; Path=/; HttpOnly; SameSite=Lax",
          "ve-fixture-ephemeral=original-process-only; Path=/; HttpOnly; SameSite=Lax",
        ]);
      }
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(fixtureHtml());
      return;
    }
    if (request.url === "/api/status") {
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ active: true, world: fixtureWorldId }));
      return;
    }
    if (request.url === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("fixture route not found");
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

async function executeInPage(win, expression) {
  if (win.isDestroyed()) throw new Error("Fixture window was destroyed");
  return win.webContents.executeJavaScript(expression);
}

async function waitFor(condition, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await condition();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

function emitRecoveryCrash(win) {
  const state = readState();
  state.triggerPid = process.pid;
  state.triggerUrl = win.webContents.getURL();
  writeState(state);
  record("gpu-crash-emitted", { type: "GPU", reason: "crashed", exitCode: 1 });
  app.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 1 });
}

function findGraphicsWarning(parent) {
  return BrowserWindow.getAllWindows().find((candidate) =>
    candidate !== parent && !candidate.isDestroyed() &&
    candidate.getParentWindow() === parent && candidate.isModal());
}

async function inspectGraphicsWarning(warning, parent) {
  const page = await executeInPage(warning, `(() => {
    const timer = document.querySelector('[role="timer"]');
    const cancel = [...document.querySelectorAll('button')]
      .find((button) => button.textContent.trim() === 'Cancel');
    const visible = (element) => {
      if (!element) return false;
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' &&
        bounds.width > 0 && bounds.height > 0;
    };
    return {
      title: document.title,
      heading: document.querySelector('h1')?.innerText ?? '',
      text: document.body.innerText,
      timer: timer?.innerText ?? '',
      timerVisible: visible(timer),
      cancelVisible: visible(cancel),
    };
  })()`);
  const bounds = warning.getBounds();
  const parentBounds = parent.getContentBounds();
  return {
    ...page,
    visible: warning.isVisible(),
    modal: warning.isModal(),
    parent: warning.getParentWindow() === parent,
    bounds,
    parentBounds,
    centerDelta: {
      x: Math.abs((bounds.x + bounds.width / 2) - (parentBounds.x + parentBounds.width / 2)),
      y: Math.abs((bounds.y + bounds.height / 2) - (parentBounds.y + parentBounds.height / 2)),
    },
  };
}

async function waitForGraphicsWarning(parent, label) {
  const warning = await waitFor(() => {
    const candidate = findGraphicsWarning(parent);
    return candidate?.isVisible() ? candidate : null;
  }, `${label} visible as a modal BrowserWindow`, 25000);
  await waitFor(async () => {
    try {
      return (await inspectGraphicsWarning(warning, parent)).title === "Graphics recovery";
    } catch {
      return false;
    }
  }, `${label} page loaded`, 10000);
  const details = await inspectGraphicsWarning(warning, parent);
  assert.equal(details.title, "Graphics recovery", `${label} document title`);
  assert.match(details.heading, /map stopped rendering/i, `${label} heading explains that the map stopped rendering`);
  assert.match(details.text, /VE Client will reload this world with OpenGL/i,
    `${label} explains that VE Client will reload this world with OpenGL`);
  assert.equal(details.timer, "10 seconds", `${label} timer begins at ten seconds`);
  assert.equal(details.timerVisible, true, `${label} timer is visible`);
  assert.equal(details.cancelVisible, true, `${label} has a visible Cancel button`);
  assert.equal(details.visible, true, `${label} is shown`);
  assert.equal(details.modal, true, `${label} is a modal Electron window`);
  assert.equal(details.parent, true, `${label} is parented to the game window`);
  assert.ok(details.bounds.width <= 560 && details.bounds.height <= 400,
    `${label} is a small standalone warning window`);
  assert.ok(details.centerDelta.x <= 2 && details.centerDelta.y <= 2,
    `${label} is centered over the parent game window`);
  return { warning, details, shownAt: windowShownAt.get(warning) ?? Date.now() };
}

async function cancelGraphicsWarning(parent, warning) {
  await executeInPage(warning, `(() => {
    const button = [...document.querySelectorAll('button')]
      .find((candidate) => candidate.textContent.trim() === 'Cancel');
    if (!button) throw new Error('Cancel button is missing');
    button.click();
    return true;
  })()`);
  await waitFor(() => warning.isDestroyed(), "the cancelled graphics warning to close", 5000);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(app.isReady(), true, "cancelling the first warning keeps the app alive");
  assert.equal(fs.existsSync(path.join(profileRoot, "graphics-recovery.json")), false,
    "cancelling the first warning creates no recovery handoff");
  assert.equal(parent.isDestroyed(), false, "cancelling the first warning keeps the game window open");
  record("graphics-warning-cancelled", { pid: process.pid });
}

async function retryGraphicsRecovery(parent) {
  const first = await waitForGraphicsWarning(parent, "first graphics warning");
  record("graphics-warning-shown", { attempt: 1, timer: first.details.timer, bounds: first.details.bounds, parentBounds: first.details.parentBounds });
  await cancelGraphicsWarning(parent, first.warning);

  emitRecoveryCrash(parent);
  const second = await waitForGraphicsWarning(parent, "retry graphics warning");
  record("graphics-warning-shown", { attempt: 2, shownAt: second.shownAt, timer: second.details.timer, bounds: second.details.bounds, parentBounds: second.details.parentBounds });
  const firstDecrease = await waitFor(async () => {
    const details = await inspectGraphicsWarning(second.warning, parent);
    const match = details.timer.match(/^(\d+)\s+seconds?$/i);
    return match && Number(match[1]) < 10 ? details.timer : null;
  }, "the retry warning countdown to decrease", 5000);
  assert.ok(Number(firstDecrease.match(/\d+/)[0]) < 10, "the retry warning countdown decreases from ten");
  record("graphics-warning-decreased", { timer: firstDecrease });
}

async function run() {
  assert.ok(fs.existsSync(mainEntry), `Build the real Electron main entry first: ${mainEntry}`);
  if (fixturePhase === "remembered") {
    record("remembered-process-started", {
      args: startupArgs,
      useAngle: app.commandLine.getSwitchValue("use-angle"),
    });
    await runMainProcess(false, "remembered");
    return;
  }
  if (!isRestoredProcess) {
    const port = Number(process.env.VE_GRAPHICS_FIXTURE_PORT);
    assert.ok(Number.isInteger(port) && port > 0, "Supervisor must provide the fixture port");
    seedProfile(port);
    writeState({
      events: readState().events,
      fixtureRoot,
      port,
      profileRoot,
      sessionRoot,
      gameId: fixtureGameId,
      serverUrl: `http://127.0.0.1:${port}/game`,
      firstPid: process.pid,
      triggerPid: null,
      restoredPid: null,
    });
    await runMainProcess(false);
    return;
  }

  const port = Number(process.env.VE_GRAPHICS_FIXTURE_PORT);
  assert.ok(Number.isInteger(port) && port > 0, "Relaunched process must retain the fixture port");
  const stateFromDisk = readState();
  const recoveryArg = startupArgs.find((arg) => arg.startsWith("--ve-graphics-recovery="));
  record("restored-process-started", {
    args: startupArgs,
    recoveryArg: recoveryArg ?? null,
    pid: process.pid,
  });
  assert.ok(recoveryArg, "Relaunched argv includes the one-use graphics recovery nonce");
  assert.equal(stateFromDisk.gameId, fixtureGameId);
  assert.equal(stateFromDisk.serverUrl, `http://127.0.0.1:${port}/game`);

  await runMainProcess(true, "recovery");
}

async function runMainProcess(restored, mode = "recovery") {
  const recoveryArg = startupArgs.find((arg) => arg.startsWith("--ve-graphics-recovery=")) ?? null;
  let finished = false;
  const finish = (exitCode) => {
    if (finished) return;
    finished = true;
    clearTimeout(watchdog);
    const state = readState();
    state.finalResult = { success: exitCode === 0, exitCode, pid: process.pid, at: new Date().toISOString() };
    writeState(state);
    app.exit(exitCode);
  };
  const watchdog = setTimeout(() => {
    record("fixture-watchdog", { restored, timeoutMs: 90000 });
    finish(1);
  }, 90000);
  watchdog.unref();

  const handledWindows = new WeakSet();
  let recoveryAssertionStarted = false;
  let launcherClickStarted = false;
  let triggerTimer;

  app.on("browser-window-created", (_event, win) => {
    win.once("show", () => {
      windowShownAt.set(win, Date.now());
      if (mode === "remembered" && win.isModal() && win.getTitle() === "Graphics recovery") {
        record("unexpected-remembered-crash-dialog");
      }
    });
    if (handledWindows.has(win)) return;
    handledWindows.add(win);
    win.webContents.on("did-navigate", (_navigationEvent, url) => {
      if (!url.startsWith("http://127.0.0.1:") || !/\/game\/?(?:$|[?#])/.test(url)) return;
      void (async () => {
        const pageReady = await waitFor(
          () => executeInPage(win, "Boolean(game?.ready && game.world?.id && game.world?.title && canvas?.ready && canvas?.scene && canvas.stage === canvas.app?.stage && canvas.app.renderer?.renderingToScreen === true && canvas.app.renderer?.gl && canvas.app.renderer.gl.drawingBufferWidth > 0 && canvas.app.renderer.gl.drawingBufferHeight > 0)"),
          "the Foundry world fixture globals",
          12000,
        );
        assert.equal(pageReady, true);
        const cookies = await win.webContents.session.cookies.get({ url: win.webContents.getURL() });
        const fixtureCookies = cookies.filter((cookie) => cookie.name.startsWith("ve-fixture-")).map((cookie) => ({
          name: cookie.name,
          value: cookie.value,
          expirationDate: cookie.expirationDate ?? null,
        }));
        record("fixture-cookie-store", {
          phase: restored ? "restored" : "original",
          cookies: fixtureCookies,
        });
        if (!restored && mode !== "remembered") {
          assert.ok(fixtureCookies.some((cookie) => cookie.name === "ve-fixture-persistent"),
            "original Electron session stores the persistent test cookie before any restart");
          assert.ok(fixtureCookies.some((cookie) => cookie.name === "ve-fixture-ephemeral"),
            "original Electron session stores the session-only test cookie before any restart");
        }
        record(restored ? "restored-world-loaded" : mode === "remembered" ? "remembered-world-loaded" : "original-world-loaded", {
          url: win.webContents.getURL(),
          pid: process.pid,
        });
        if (!restored && mode !== "remembered") {
          if (triggerTimer) return;
          triggerTimer = setTimeout(async () => {
            await executeInPage(win, "__veLoseContext()");
            await waitFor(() => executeInPage(win, "canvas.app.renderer.gl.isContextLost() === true"), "the original WebGL context loss", 5000);
            const contextLost = await executeInPage(win, "canvas.app.renderer.gl.isContextLost() === true");
            assert.equal(contextLost, true, "fixture exposes the lost Pixi WebGL context");
            record("graphics-opt-out-event-emitted", { type: "GPU", reason: "crashed", exitCode: 1 });
            app.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 1 });
            setTimeout(async () => {
              try {
                assert.equal(app.isReady(), true, "saved opt-out keeps the original app process alive");
                assert.equal(fs.existsSync(path.join(profileRoot, "graphics-recovery.json")), false,
                  "saved opt-out does not create a recovery handoff");
                record("graphics-opt-out-preserved", { pid: process.pid });
                await executeInPage(win, "__veRestoreContext()");
                await waitFor(() => executeInPage(win, "canvas.app.renderer.gl.isContextLost() === false"), "the fixture WebGL context restoration", 5000);
                const userDataPath = path.join(profileRoot, "userData.json");
                const userData = JSON.parse(fs.readFileSync(userDataPath, "utf8"));
                userData.app.automaticGraphicsRecovery = true;
                fs.writeFileSync(userDataPath, JSON.stringify(userData, null, 2));
                record("graphics-opt-in-enabled", { pid: process.pid });
                await executeInPage(win, "__veLoseContext()");
                await waitFor(() => executeInPage(win, "canvas.app.renderer.gl.isContextLost() === true"), "the opt-in WebGL context loss", 5000);
                record("graphics-opt-in-crash-emitted", { type: "GPU", reason: "crashed", exitCode: 1 });
                app.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 1 });
                await retryGraphicsRecovery(win);
              } catch (error) {
                record("fixture-assertion-failed", { message: error.message, stack: error.stack });
                finish(1);
              }
            }, 4500);
          }, 500);
          return;
        }
        if (recoveryAssertionStarted) return;
        if (mode === "remembered") {
          const rendered = await waitFor(() => executeInPage(win, "canvas.app.renderer.renderedFrames > 0"), "a healthy Foundry canvas frame", 10000);
          assert.equal(rendered, true);
          assert.equal(findGraphicsWarning(win), undefined,
            "a normal remembered-world launch skips the crash recovery dialog");
          const angle = app.commandLine.getSwitchValue("use-angle");
          assert.equal(angle, "gl", "the remembered world start selects OpenGL before the game window opens");
          const glDetails = await executeInPage(win, "globalThis.__veRealRenderer");
          assert.ok(glDetails?.drawingBuffer?.width > 0 && glDetails?.drawingBuffer?.height > 0);
          record("remembered-world-opened-with-opengl", { worldId: fixtureWorldId, angle, renderer: glDetails });
          const journal = readState();
          journal.rememberedUrl = win.webContents.getURL();
          journal.rememberedRenderer = glDetails;
          writeState(journal);
          launcherClickStarted = true;
          await executeInPage(win, "window.api.returnToServerSelect()");
          await waitFor(() => win.webContents.getURL().startsWith("http://localhost:5173/"), "the trusted launcher after returning from the world", 15000);
          const listedAfterRestart = await waitFor(async () => {
            const records = await executeInPage(win, "window.api.rememberedGraphicsWorlds(" + JSON.stringify(fixtureGameId) + ")");
            return records?.some((record) => record.worldId === fixtureWorldId && record.worldName === fixtureWorldName) ? records : null;
          }, "the persisted world memory in the trusted launcher", 10000);
          assert.deepEqual(listedAfterRestart, [{ worldId: fixtureWorldId, worldName: fixtureWorldName }]);
          const forgotten = await executeInPage(win, "window.api.forgetWorldGraphics(" + JSON.stringify(fixtureGameId) + ", " + JSON.stringify(fixtureWorldId) + ")");
          assert.equal(forgotten, true, "the trusted launcher can reset a remembered world");
          assert.deepEqual(await executeInPage(win, "window.api.rememberedGraphicsWorlds(" + JSON.stringify(fixtureGameId) + ")"), [],
            "forgetting the world removes its saved OpenGL preference");
          record("remembered-world-forgotten", { worldId: fixtureWorldId });
          finish(0);
          return;
        }
        if (!restored) return;
        recoveryAssertionStarted = true;
        const notice = await waitFor(async () => {
          const result = await executeInPage(win, `(() => {
            const notices = [...document.querySelectorAll('#ve-graphics-recovery-notice')];
            if (!notices.length) return null;
            const notice = notices[0];
            const style = getComputedStyle(notice);
            const bounds = notice.getBoundingClientRect();
            return {
              count: notices.length,
              tag: notice.tagName,
              text: notice.innerText,
              aria: notice.getAttribute('aria-label'),
              modal: notice.getAttribute('aria-modal'),
              statusRole: Boolean(notice.querySelector('[role="status"]')),
              display: style.display,
              visibility: style.visibility,
              bounds: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height },
              viewport: { width: innerWidth, height: innerHeight },
            };
          })()`);
          return result;
        }, "the nonmodal recovery notice", 15000);
        assert.equal(notice.count, 1, "one recovery notice is visible");
        assert.match(notice.text, /OpenGL/i, "notice names the fallback renderer");
        assert.equal(notice.aria, "Graphics recovery");
        assert.equal(notice.tag, "ASIDE", "notice is a nonmodal banner");
        assert.equal(notice.modal, null, "notice does not claim modal behavior");
        assert.equal(notice.statusRole, true, "notice exposes a status to assistive technology");
        assert.notEqual(notice.display, "none");
        assert.notEqual(notice.visibility, "hidden");
        assert.ok(notice.bounds.width > 0 && notice.bounds.height > 0 && notice.bounds.top >= 0 &&
          notice.bounds.left >= 0 && notice.bounds.left + notice.bounds.width <= notice.viewport.width &&
          notice.bounds.top + notice.bounds.height <= notice.viewport.height,
        "notice is laid out visibly within the restored world viewport");
        await waitFor(() => executeInPage(win, "canvas.app.renderer.gl.isContextLost() === false && canvas.app.renderer.renderedFrames > 0"),
          "a successful healthy Foundry canvas render", 10000);
        const journal = readState();
        journal.restoredPid = process.pid;
        journal.restoredUrl = win.webContents.getURL();
        journal.notice = notice;
        journal.recoveryArg = recoveryArg;
        journal.useAngle = app.commandLine.getSwitchValue("use-angle");
        journal.realRenderer = await executeInPage(win, "globalThis.__veRealRenderer");
        writeState(journal);
        assert.ok(journal.realRenderer?.renderer, "restored fixture has a working WebGL renderer on this machine");
        assert.ok(journal.realRenderer.drawingBuffer?.width > 0 && journal.realRenderer.drawingBuffer?.height > 0,
          "the recovered Foundry canvas has a nonzero drawing buffer");
        assert.equal(await executeInPage(win, "canvas.app.renderer.gl.isContextLost() === false && canvas.app.renderer.renderedFrames > 0"), true,
          "a healthy Foundry renderer drew a frame before per-world graphics memory is accepted");
        assert.match(`${journal.realRenderer.renderer} ${journal.realRenderer.unmaskedRenderer ?? ""}`, /OpenGL/i,
          "the real WebGL context reports the OpenGL ANGLE backend after relaunch");

        const target = readState().savedTarget;
        assert.ok(target, "the original process persisted the one-use recovery target before quitting");
        assert.equal(target.gameId, fixtureGameId, "recovery carries the originally selected saved profile");
        assert.equal(target.url, journal.restoredUrl);
        assert.equal(target.autoLogin, false, "recovery preserves the saved login choice");
        assert.equal(target.partition, 0, "recovery restores the original default session partition");
        assert.equal(target.worldId, fixtureWorldId, "the crash handoff retains the active Foundry world id");
        const requestLines = fs.readFileSync(requestLogPath, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
        const gameRequests = requestLines.filter((request) => request.destination === "document" &&
          ["/game", "/game/"].includes(new URL(request.url, journal.restoredUrl).pathname));
        const targetSavedAt = Date.parse(readState().events.find((event) => event.event === "saved-recovery-target").at);
        const firstRestoredGameRequest = gameRequests.find((request) => Date.parse(request.at) > targetSavedAt);
        assert.ok(firstRestoredGameRequest, "the restored process requested the saved world after the handoff was written");
        assert.match(firstRestoredGameRequest.cookie, /ve-fixture-persistent=selected-profile-session/,
          "the first restored-process /game request retains the persistent cookie set by the original process");
        assert.doesNotMatch(firstRestoredGameRequest.cookie, /ve-fixture-ephemeral=/,
          "a session-only cookie is not presented as persisted across a clean restart");

        record("duplicate-gpu-events-emitted", { count: 2 });
        app.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 1 });
        app.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 1 });
        setTimeout(() => {
          const finalState = readState();
          assert.equal(finalState.restoredPid, process.pid, "duplicate GPU notifications did not start another process");
          assert.equal(finalState.lastEvent, "duplicate-gpu-events-emitted");
          record("PASS graphics relaunch recovery", {
            processCount: new Set(finalState.events.filter((event) => ["gpu-crash-emitted", "restored-process-started"].includes(event.event)).map((event) => event.pid)).size,
            url: finalState.restoredUrl,
            gameId: fixtureGameId,
            autoLogin: false,
          });
          finish(0);
        }, 16500);
      })().catch((error) => {
        record("fixture-assertion-failed", { message: error.message, stack: error.stack });
        finish(1);
      });
    });

    win.webContents.on("did-finish-load", () => {
      const rememberedOpenGL = mode === "remembered" && app.commandLine.getSwitchValue("use-angle") === "gl";
      if ((restored && mode !== "remembered") || launcherClickStarted || !win.webContents.getURL().startsWith("http://localhost:5173/")) return;
      launcherClickStarted = true;
      void (async () => {
        if (mode === "remembered") {
          assert.equal(findGraphicsWarning(win), undefined,
            "a normal remembered launch does not show a crash recovery dialog");
        }
        if (mode === "remembered" && !rememberedOpenGL) {
          const records = await executeInPage(win, "window.api.rememberedGraphicsWorlds(" + JSON.stringify(fixtureGameId) + ")");
          assert.deepEqual(records, [{ worldId: fixtureWorldId, worldName: fixtureWorldName }],
            "the trusted launcher reads the persisted world id and title through IPC");
          record("remembered-world-listed", { records });
        }
        const clicked = await waitFor(async () => executeInPage(win, `(() => {
        const item = [...document.querySelectorAll('[data-game-id]')]
          .find((node) => node.getAttribute('data-game-id') === ${JSON.stringify(fixtureGameId)});
        const button = item?.querySelector('.game-main-button');
        if (!button) return false;
        button.click();
        return true;
      })()`), "the saved fake server tile", 25000);
        assert.equal(clicked, true);
        if (mode === "remembered" && !rememberedOpenGL) {
          record("remembered-launch-clicked", { gameId: fixtureGameId, worldId: fixtureWorldId });
          await waitFor(() => {
            const requests = fs.readFileSync(requestLogPath, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
            const clickedAt = Date.parse(readState().events.find((event) => event.event === "remembered-launch-clicked").at);
            return requests.some((request) => new URL(request.url, "http://127.0.0.1").pathname === "/api/status" && Date.parse(request.at) > clickedAt);
          }, "the fresh Foundry status request", 15000);
          record("remembered-status-confirmed", { active: true, worldId: fixtureWorldId });
        } else {
          record("saved-server-launched", { gameId: fixtureGameId, autoLogin: false });
        }
      })().catch((error) => {
        record("fixture-assertion-failed", { message: error.message, stack: error.stack });
        finish(1);
      });
    });
  });

  app.on("before-quit", () => {
    if (fixturePhase === "remembered") {
      const state = readState();
      const clickedAt = Date.parse(state.events.find((event) => event.event === "remembered-launch-clicked")?.at ?? "");
      if (Number.isFinite(clickedAt) && fs.existsSync(requestLogPath)) {
        const statusRequest = fs.readFileSync(requestLogPath, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line))
          .find((request) => new URL(request.url, "http://127.0.0.1").pathname === "/api/status" && Date.parse(request.at) > clickedAt);
        if (statusRequest?.response?.active === true && statusRequest.response.world === fixtureWorldId) {
          record("remembered-status-confirmed", { active: true, worldId: statusRequest.response.world });
        }
      }
      record("remembered-process-quitting", { useAngle: app.commandLine.getSwitchValue("use-angle") });
    }
    const recoveryFile = path.join(profileRoot, "graphics-recovery.json");
    if (fs.existsSync(recoveryFile)) {
      try {
        const target = JSON.parse(fs.readFileSync(recoveryFile, "utf8"));
        const state = readState();
        state.savedTarget = target;
        state.savedTargetAtQuit = true;
        writeState(state);
        assert.equal(target.gameId, fixtureGameId);
        assert.equal(target.url, state.triggerUrl);
        assert.equal(target.autoLogin, false);
        record("saved-recovery-target", {
          gameId: target.gameId,
          url: target.url,
          partition: target.partition,
          autoLogin: target.autoLogin,
          worldId: target.worldId ?? null,
          remembered: target.remembered === true,
        });
      } catch (error) {
        record("fixture-target-read-failed", { message: error.message });
      }
    }
  });

  require(mainEntry);

  if (restored) {
    const angleArgs = startupArgs.filter((arg) => arg.startsWith("--use-angle"));
    record("restored-graphics-settings", {
      useAngle: app.commandLine.getSwitchValue("use-angle"),
      angleArgs,
    });
    assert.equal(app.commandLine.getSwitchValue("use-angle"), "gl", "production startup selects OpenGL before creating the restored window");
    setTimeout(() => {
      if (!recoveryAssertionStarted && !finished) {
        record("restored-world-not-observed", { windows: BrowserWindow.getAllWindows().length });
        finish(1);
      }
    }, 45000).unref();
  }
}

async function supervise() {
  if (process.platform !== "win32") {
    console.log("SKIP graphics relaunch fixture: production recovery is Windows-only");
    return;
  }
  assert.ok(fs.existsSync(mainEntry), `Build the real Electron main entry first: ${mainEntry}`);
  fs.mkdirSync(ensureInsideRoot(cacheRoot), { recursive: true });
  fs.mkdirSync(ensureInsideRoot(fixtureRoot), { recursive: true });
  assertFixtureCacheBoundary();
  const server = await startServer();
  const environment = {
    ...process.env,
    VE_GRAPHICS_FIXTURE_RUN: runId,
    VE_GRAPHICS_FIXTURE_PORT: String(server.address().port),
    TEMP: tempRoot,
    TMP: tempRoot,
    TMPDIR: tempRoot,
  };
  const electronPath = typeof electronPackage === "string" ? electronPackage : electronPackage.default;
  assert.equal(typeof electronPath, "string", "Node supervisor resolves the installed Electron executable");
  console.log(`[graphics-fixture] supervisor run=${runId} profile=${profileRoot} fixture=http://127.0.0.1:${environment.VE_GRAPHICS_FIXTURE_PORT}/game`);
  const pids = new Set();
  const stdoutFd = fs.openSync(ensureInsideRoot(childStdoutPath), "a");
  const stderrFd = fs.openSync(ensureInsideRoot(childStderrPath), "a");
  let childLogHandlesClosed = false;
  const closeChildLogHandles = () => {
    if (childLogHandlesClosed) return;
    childLogHandlesClosed = true;
    fs.closeSync(stdoutFd);
    fs.closeSync(stderrFd);
  };
  const childLogs = () => ({
    stdout: fs.readFileSync(childStdoutPath, "utf8").slice(-12000),
    stderr: fs.readFileSync(childStderrPath, "utf8").slice(-8000),
  });
  const launchElectron = (env) => {
    const child = spawn(electronPath, [__filename], {
      cwd: root,
      env,
      stdio: ["ignore", stdoutFd, stderrFd],
      windowsHide: true,
    });
    if (Number.isInteger(child.pid)) pids.add(child.pid);
    return child;
  };
  launchElectron(environment);
  const waitForResult = async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const state = readState();
      if (state.finalResult) return state.finalResult;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return null;
  };
  const waitForProcessExit = async (pid, timeoutMs = 20000) => {
    if (!Number.isInteger(pid)) return;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try { process.kill(pid, 0); } catch { return; }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`Electron process ${pid} did not exit after reporting its fixture result`);
  };
  let result = await waitForResult(150000);
  if (!result?.success) {
    const state = readState();
    const assertion = [...state.events].reverse().find((event) => event.event === "fixture-assertion-failed" || event.event === "fixture-startup-failed");
    console.error(`[graphics-fixture] ${result ? "FAIL" : "timeout"} initial/recovered run ${JSON.stringify({ result, lastEvent: state.lastEvent, assertion, childLogs: childLogs() })}`);
    for (const pid of pids) { try { process.kill(pid); } catch {} }
    server.close();
    closeChildLogHandles();
    try { fs.rmSync(ensureInsideRoot(fixtureRoot), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); }
    catch (error) { console.error(`[graphics-fixture] kept fixture files because cleanup was blocked: ${error.message}`); }
    process.exitCode = 1;
    return;
  }
  const recoveryResult = result;
  await waitForProcessExit(recoveryResult.pid);
  const stateBeforeRememberedStart = readState();
  stateBeforeRememberedStart.finalResult = null;
  stateBeforeRememberedStart.events.push({ event: "remembered-start-requested", at: new Date().toISOString(), pid: process.pid });
  writeState(stateBeforeRememberedStart);
  launchElectron({ ...environment, VE_GRAPHICS_FIXTURE_PHASE: "remembered" });
  result = await waitForResult(120000);
  if (!result) {
    const state = readState();
    console.error(`[graphics-fixture] timed out waiting for remembered-world relaunch; last event: ${state.lastEvent ?? "none"}`);
    for (const pid of pids) { try { process.kill(pid); } catch {} }
    server.close();
    console.error(`[graphics-fixture] child logs ${JSON.stringify(childLogs())}`);
    closeChildLogHandles();
    try { fs.rmSync(ensureInsideRoot(fixtureRoot), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); }
    catch (error) { console.error(`[graphics-fixture] kept fixture files because cleanup was blocked: ${error.message}`); }
    process.exitCode = 1;
    return;
  }
  await waitForProcessExit(result.pid);
  for (const pid of pids) { try { await waitForProcessExit(pid, 1000); } catch {} }
  server.close();
  const capturedChildLogs = childLogs();
  closeChildLogHandles();
  const finalState = readState();
  const requests = fs.readFileSync(requestLogPath, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
  const rememberedClick = finalState.events.find((event) => event.event === "remembered-launch-clicked");
  const rememberedQuit = finalState.events.find((event) => event.event === "remembered-process-quitting");
  const prematureWorldRequest = rememberedClick && requests.find((request) =>
    request.destination === "document" && ["/game", "/game/"].includes(new URL(request.url, finalState.restoredUrl).pathname) &&
    Date.parse(request.at) > Date.parse(rememberedClick.at) && (!rememberedQuit || Date.parse(request.at) < Date.parse(rememberedQuit.at)));
  try {
    // Measure the handoff from the supervisor, which outlives the restarting process.
    const warning = finalState.events.find(entry => entry.event === "graphics-warning-shown" && entry.attempt === 2);
    const handoff = finalState.events.find(entry => entry.event === "saved-recovery-target");
    const elapsedMs = Date.parse(handoff?.at) - warning?.shownAt;
    assert.ok(finalState.events.some(entry => entry.event === "graphics-warning-cancelled"));
    assert.ok(finalState.events.some(entry => entry.event === "graphics-warning-decreased"));
    assert.ok(elapsedMs >= 10000, `the warning appeared at least ten seconds before handoff (observed ${elapsedMs} ms)`);
    console.log(`[graphics-fixture] PASS warning was cancelled once and displayed for ${elapsedMs} ms before restart`);
    assert.ok(rememberedClick, "a later normal start launches the saved server tile");
    assert.ok(!finalState.events.some(entry => entry.event === "unexpected-remembered-crash-dialog"),
      "a fresh remembered launch bypasses the crash countdown");
    assert.ok(finalState.events.some((event) => event.event === "remembered-world-listed"),
      "trusted launcher IPC lists the remembered world and title");
    assert.ok(finalState.events.some((event) => event.event === "remembered-status-confirmed"),
      "the later start receives fresh active Foundry status for the remembered world");
    assert.equal(prematureWorldRequest, undefined,
      "the default renderer does not open /game before the remembered world restart");
    assert.ok(finalState.events.some((event) => event.event === "remembered-world-opened-with-opengl"),
      "the normal start resumes with OpenGL after a matching active-world response");
    assert.ok(finalState.events.some((event) => event.event === "remembered-world-forgotten"),
      "the trusted launcher can reset the remembered graphics preference");
    assert.notEqual(result.pid, recoveryResult.pid, "the remembered start is a new Electron process after the initial recovery");
    const proactiveTarget = [...finalState.events].reverse().find((event) => event.event === "saved-recovery-target");
    assert.equal(proactiveTarget?.worldId, fixtureWorldId, "the proactive handoff retains the selected Foundry world id");
    assert.equal(proactiveTarget?.remembered, true, "only the proactive handoff is marked as a remembered graphics restart");
    assert.equal(result.success, true);
  } catch (error) {
    result = { ...result, success: false, message: error.message };
    console.error(`[graphics-fixture] remembered-start assertion failed: ${error.stack ?? error}`);
  }
  if (result.success) {
    const rememberedOpen = finalState.events.find((event) => event.event === "remembered-world-opened-with-opengl");
    const forgotten = finalState.events.find((event) => event.event === "remembered-world-forgotten");
    const restoredRequest = requests
      .find((request) => request.destination === "document" &&
        ["/game", "/game/"].includes(new URL(request.url, finalState.restoredUrl).pathname) &&
        Date.parse(request.at) > Date.parse(finalState.events.find((event) => event.event === "saved-recovery-target").at));
    console.log(`[graphics-fixture] PASS ${JSON.stringify({ recovery: recoveryResult, rememberedStart: result, worldOpened: rememberedOpen, reset: forgotten, renderer: finalState.realRenderer, rememberedRenderer: finalState.rememberedRenderer, restoredRequestCookie: restoredRequest?.cookie })}`);
  } else {
    const failure = [...finalState.events].reverse().find((event) => /failed|watchdog|not-observed/.test(event.event));
    let restoredRequestCookie = null;
    if (fs.existsSync(requestLogPath) && finalState.restoredUrl) {
      const targetSavedEvent = finalState.events.find((event) => event.event === "saved-recovery-target");
      const restoredRequest = fs.readFileSync(requestLogPath, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line))
        .find((request) => request.destination === "document" &&
          ["/game", "/game/"].includes(new URL(request.url, finalState.restoredUrl).pathname) &&
          Date.parse(request.at) > Date.parse(targetSavedEvent.at));
      restoredRequestCookie = restoredRequest?.cookie ?? null;
    }
    const cookieStores = finalState.events.filter((event) => event.event === "fixture-cookie-store");
    console.error(`[graphics-fixture] FAIL ${JSON.stringify({ failure: result.message ?? failure ?? finalState.finalResult, renderer: finalState.realRenderer, cookieStores, restoredRequestCookie, childLogs: capturedChildLogs })}`);
  }
  try { fs.rmSync(ensureInsideRoot(fixtureRoot), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); }
  catch (error) { console.error(`[graphics-fixture] kept fixture files because cleanup was blocked: ${error.message}`); }
  process.exitCode = result.success ? 0 : 1;
}

if (isElectronProcess) {
  run().catch((error) => {
    record("fixture-startup-failed", { message: error.message, stack: error.stack });
    const state = readState();
    state.finalResult = { success: false, exitCode: 1, pid: process.pid, message: error.message };
    writeState(state);
    app.exit(1);
  });
} else {
  supervise().catch((error) => {
    console.error(`[graphics-fixture] supervisor failed: ${error.stack ?? error}`);
    process.exitCode = 1;
  });
}
