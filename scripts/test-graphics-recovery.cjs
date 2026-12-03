const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

require.extensions[".ts"] = (loaded, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  loaded._compile(outputText, filename);
};

const { AppConfigSchema } = require("../src/schemas.ts");
const {
  confirmLostCanvas,
  createWorldGraphicsStore,
  graphicsServerKey,
  graphicsStatusUrl,
  renderedWorldScript,
  isGraphicsCrash,
  lostCanvasScript,
  recoveryGameUrl,
  saveRecoveryTarget,
  takeRecoveryTarget,
} = require("../src/utils/graphicsRecovery.ts");

// Exercise the real Electron handlers without restarting the test process or
// presenting an OS dialog. The end-to-end fixture covers the accepted restart.
async function checkRestartGuards() {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/main.ts"),
    "utf8",
  );
  const tree = ts.createSourceFile(
    "main.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const names = [
    "graphicsRecoveryEnabled",
    "handleGraphicsCrash",
    "restartForGraphics",
    "prepareWorldGraphics",
    "readGraphicsDiagnostic",
  ];
  const code = tree.statements
    .filter(
      (item) =>
        ts.isFunctionDeclaration(item) && names.includes(item.name?.text),
    )
    .map((item) => item.getText(tree))
    .join("\n");
  const win = {
    isDestroyed: () => false,
    webContents: {
      id: 1,
      on() {},
      removeListener() {},
      isDestroyed: () => false,
      getURL: () => "https://example.test/game",
      executeJavaScript: async () => "fixture",
    },
  };
  const second = { webContents: { getURL: () => "https://another.test/game" } };
  let prompts = 0;
  let countdowns = 0;
  const config = {};
  const switches = new Set();
  const context = vm.createContext({
    app: {
      isReady: () => true,
      commandLine: { hasSwitch: (name) => switches.has(name) },
    },
    setTimeout, clearTimeout,
    process: { platform: "win32" },
    getAppConfig: () => config,
    recoveryLaunch: null,
    graphicsRestartPending: false,
    closeWorldLoadingOverlay() {},
    showGraphicsRestartCountdown: async () => { countdowns++; return true; },
    confirmLostCanvas: async () => true,
    savedRecoveryGame: () => ({ name: "Game" }),
    BrowserWindow: { getAllWindows: () => [win, second] },
    hostedLauncherWindows: new WeakMap(),
    favoritesPopupWindow: null,
    worldLoadingOverlays: new Map(),
    windowsData: { 1: { selectedServerName: "Game" } },
    dialog: {
      showMessageBox: async () => {
        prompts++;
        return { response: 1 };
      },
    },
  });
  vm.runInContext(
    ts.transpileModule(code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText,
    context,
  );
  assert.equal(context.graphicsRecoveryEnabled(), true);
  config.automaticGraphicsRecovery = false;
  assert.equal(context.graphicsRecoveryEnabled(), false);
  config.automaticGraphicsRecovery = true;
  config.disableHardwareAcceleration = true;
  assert.equal(context.graphicsRecoveryEnabled(), false);
  config.disableHardwareAcceleration = false;
  for (const flag of ["use-angle", "use-gl", "disable-gpu"]) {
    switches.add(flag);
    assert.equal(context.graphicsRecoveryEnabled(), false);
    switches.delete(flag);
  }
  for (const platform of ["linux", "darwin"]) {
    context.process.platform = platform;
    assert.equal(context.graphicsRecoveryEnabled(), false);
  }
  context.process.platform = "win32";
  const incident = { handled: false };
  for (let i = 0; i < 2; i++) {
    await context.handleGraphicsCrash(
      win,
      win.webContents.getURL(),
      {},
      incident,
    );
  }
  assert.equal(
    prompts,
    1,
    "declining in one window protects the other windows",
  );
  assert.equal(context.graphicsRestartPending, false);
  assert.equal(countdowns, 1, "one crash shows one countdown across windows");
  context.showGraphicsRestartCountdown = async () => false;
  await context.handleGraphicsCrash(win, win.webContents.getURL(), {}, { handled: false });
  assert.equal(prompts, 1, "cancelling the countdown skips the restart confirmation");
  assert.equal(context.graphicsRestartPending, false);

  const url = "https://example.test/game";
  let status = { active: true, world: "different" };
  let lookups = 0;
  const localSession = { fetch: async () => {
    lookups++;
    if (status instanceof Error) throw status;
    return { ok: true, json: async () => status };
  } };
  const event = { sender: { getURL: () => "file:///launcher", session: localSession } };
  Object.assign(context, {
    graphicsLauncher: () => win,
    graphicsServerKey, graphicsStatusUrl, recoveryGameUrl,
    savedRecoveryGame: () => ({ url }),
    worldGraphics: { list: () => [{ worldId: "known", worldName: "Known world", url }] },
    session: { defaultSession: localSession },
    getHostedServiceFromUrl: () => null,
    AbortSignal,
    log: { warn() {} },
  });
  for (const response of [
    { active: true, world: "different" }, { active: false, world: "known" },
    { active: true }, new Error("server unavailable"),
  ]) {
    status = response;
    assert.equal(await context.prepareWorldGraphics(event, 1), false);
  }
  assert.equal(lookups, 4);
  config.automaticGraphicsRecovery = false;
  status = { active: true, world: "known" };
  assert.equal(await context.prepareWorldGraphics(event, 1), false);
  assert.equal(lookups, 4, "disabling recovery skips all status checks");
  assert.equal(prompts, 1, "other and unknown worlds open without a restart prompt");
}

async function main() {
  await checkRestartGuards();
  let onFrame;
  const gl = {
    isContextLost: () => false,
    drawingBufferWidth: 16,
    drawingBufferHeight: 16,
    getExtension: () => null,
  };
  const renderer = {
    gl,
    renderingToScreen: false,
    on: (_name, cb) => {
      onFrame = cb;
    },
    off: () => {
      onFrame = undefined;
    },
  };
  const page = {
    canvas: { ready: true, scene: {}, app: { renderer } },
    game: { ready: true, world: { id: "ember", title: "Ember" } },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
  };
  const frame = vm.runInNewContext(renderedWorldScript("ember"), page);
  onFrame();
  assert.equal(
    typeof onFrame,
    "function",
    "an offscreen texture does not confirm the map rendered",
  );
  renderer.renderingToScreen = true;
  onFrame();
  assert.equal((await frame).worldId, "ember");
  assert.equal(onFrame, undefined);
  assert.equal(
    await vm.runInNewContext(renderedWorldScript("different"), page),
    null,
  );
  assert.equal(
    AppConfigSchema.parse({ games: [] }).automaticGraphicsRecovery,
    true,
  );
  assert.equal(
    AppConfigSchema.parse({ games: [], automaticGraphicsRecovery: false })
      .automaticGraphicsRecovery,
    false,
  );
  for (const reason of ["crashed", "abnormal-exit"])
    assert.ok(isGraphicsCrash({ type: "GPU", reason }));
  for (const reason of ["clean-exit", "killed", "oom", "integrity-failure"])
    assert.ok(!isGraphicsCrash({ type: "GPU", reason }));
  assert.ok(!isGraphicsCrash({ type: "Utility", reason: "crashed" }));
  const canvas = { app: { renderer: { gl: { isContextLost: () => true } } } };
  assert.equal(vm.runInNewContext(lostCanvasScript, { canvas }), true);
  assert.equal(
    vm.runInNewContext(lostCanvasScript, {
      canvas,
      game: { settings: { get: () => true } },
    }),
    false,
  );
  assert.equal(vm.runInNewContext(lostCanvasScript, {}), false);
  const confirm = (values, inWorld = () => true) =>
    confirmLostCanvas(
      async () => values.shift() ?? false,
      inWorld,
      async () => {},
    );
  assert.equal(await confirm([false, true, false, true]), false);
  assert.equal(await confirm([false, true, true]), true);
  assert.equal(await confirm([true, true], () => false), false);

  const base = "https://world.example/table";
  const url = base + "/game";
  assert.equal(recoveryGameUrl(base, url + "?key=private#tab"), url);
  assert.equal(
    recoveryGameUrl(base, "https://someone:secret@world.example/game"),
    null,
  );
  assert.equal(recoveryGameUrl(base, "https://elsewhere.example/game"), null);
  assert.equal(recoveryGameUrl(base, "file:///game"), null);
  assert.equal(recoveryGameUrl(base, base + "/join"), null);
  const hosted = "https://game.forge-vtt.com/game";
  assert.equal(recoveryGameUrl("https://forge-vtt.com", hosted), hosted);
  assert.equal(
    recoveryGameUrl(
      "https://forge-vtt.com",
      "https://forge-vtt.com.example/game",
    ),
    null,
  );

  const temp = fs.mkdtempSync(
    path.join(__dirname, "..", ".graphics-recovery-test-"),
  );
  try {
    assert.equal(
      graphicsStatusUrl("https://server.example/foundry"),
      "https://server.example/foundry/api/status",
    );
    assert.equal(
      graphicsStatusUrl("https://server.example/table/game/?x=1"),
      "https://server.example/table/api/status",
    );
    assert.equal(graphicsStatusUrl("file:///game"), null);
    const key = graphicsServerKey(0, base);
    const store = createWorldGraphicsStore(temp);
    store.remember(key, url, { worldId: "ember", worldName: "Ember" });
    store.remember(key, url, {
      worldId: "other",
      worldName: "Different world",
    });
    assert.equal(createWorldGraphicsStore(temp).list(key).length, 2);
    assert.equal(
      store.list(graphicsServerKey(0, "https://replacement.example")).length,
      0,
    );
    assert.equal(
      store.list(graphicsServerKey(0, base, "another-computer")).length,
      0,
    );
    assert.equal(store.forget(key, "ember"), true);
    assert.deepEqual(
      store.list(key).map((entry) => entry.worldId),
      ["other"],
    );
    const target = { gameId: 0, url, partition: 2, autoLogin: false };
    const token = saveRecoveryTarget(temp, target);
    const restored = takeRecoveryTarget(temp, token);
    for (const key of Object.keys(target))
      assert.equal(restored[key], target[key]);
    assert.equal(
      takeRecoveryTarget(temp, token),
      null,
      "each restart is single-use",
    );
    const stale = saveRecoveryTarget(temp, target);
    assert.equal(
      takeRecoveryTarget(temp, ""),
      null,
      "a manual launch starts normally",
    );
    assert.equal(takeRecoveryTarget(temp, stale), null);
    saveRecoveryTarget(temp, target);
    assert.equal(takeRecoveryTarget(temp, "wrong nonce"), null);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  console.log(
    "PASS recovery defaults, GPU exit types, transient and disabled canvases, game URL boundaries and single-use restart data",
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
