import fs from "fs";
import path from "path";
import { hostname } from "os";
import { createHash, randomUUID } from "crypto";
import { z } from "zod";
import { GameIdSchema } from "../schemas";
import {
  getHostedServiceFromUrl,
  isHostedGameServerUrl,
} from "./hostedServiceNavigation";

export const recoverySwitch = "ve-graphics-recovery";
const resumeSchema = z.object({
  token: z.uuid(),
  gameId: GameIdSchema,
  url: z.string(),
  partition: z.union([z.number().int().nonnegative(), z.literal("hosted")]),
  autoLogin: z.boolean(),
  worldId: z.string().min(1).max(256).optional(),
  worldName: z.string().min(1).max(512).optional(),
  remembered: z.literal(true).optional(),
});
export type RecoveryTarget = Omit<z.infer<typeof resumeSchema>, "token">;

const worldSchema = z.object({
  worldId: z.string().min(1).max(256),
  worldName: z.string().min(1).max(512),
});
const entrySchema = worldSchema.extend({ server: z.string(), url: z.string() });
type GraphicsWorld = z.infer<typeof worldSchema>;

// Keep machine-specific outcomes outside importable server settings. Changing
// the address of an existing tile must not apply the old server's history.
export function graphicsServerKey(
  id: string | number,
  savedUrl: string,
  device = hostname(),
) {
  return createHash("sha256")
    .update(JSON.stringify([device, id, savedUrl]))
    .digest("hex");
}

export function createWorldGraphicsStore(directory: string) {
  const file = path.join(directory, "world-graphics.json");
  function read() {
    if (!fs.existsSync(file)) return [];
    try {
      const data = z
        .array(entrySchema)
        .safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
      return data.success ? data.data : [];
    } catch (error) {
      if (error instanceof SyntaxError) return [];
      throw error;
    }
  }
  function write(entries: z.infer<typeof entrySchema>[]) {
    const temp = file + "." + randomUUID();
    try {
      fs.writeFileSync(temp, JSON.stringify(entries), {
        flag: "wx",
        mode: 0o600,
      });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  return {
    list(server: string) {
      return read().filter((entry) => entry.server === server);
    },
    remember(server: string, url: string, world: GraphicsWorld) {
      const entry = entrySchema.parse({ server, url, ...world });
      const entries = read().filter(
        (item) => item.server !== server || item.worldId !== world.worldId,
      );
      write([...entries, entry]);
    },
    forget(server: string, worldId: string) {
      const entries = read();
      const remaining = entries.filter(
        (entry) => entry.server !== server || entry.worldId !== worldId,
      );
      if (entries.length === remaining.length) return false;
      write(remaining);
      return true;
    },
  };
}

// Foundry's status route returns the active world's package ID. Resolve it at
// the configured server or route prefix, never an old hosted redirect target.
export function graphicsStatusUrl(savedUrl: string) {
  const url = new URL(savedUrl);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return null;
  url.search = "";
  url.hash = "";
  url.pathname =
    url.pathname
      .replace(/\/(?:game|join|auth|setup)\/?$/, "/")
      .replace(/\/?$/, "/") + "api/status";
  return url.href;
}

// Learn from an on-screen Pixi frame after the recovered world and its scene
// are ready. Texture compilation, login screens and a ready flag alone don't
// establish that the map made it to the GPU.
export function renderedWorldScript(expectedId: string) {
  return `new Promise(resolve => {
    const expected = ${JSON.stringify(expectedId)};
    let renderer;
    let completed = false;
    const finish = (value) => {
      if (completed) return;
      completed = true;
      clearInterval(poll);
      clearTimeout(timeout);
      renderer?.off("postrender", frame);
      resolve(value);
    };
    const frame = () => {
      const scene = globalThis.canvas;
      const world = globalThis.game?.world;
      const gl = renderer?.gl;
      if (world?.id !== expected) return finish(null);
      if (!scene?.ready || !scene.scene || scene.app.renderer !== renderer ||
          renderer.renderingToScreen !== true || !gl || gl.isContextLost() ||
          !gl.drawingBufferWidth || !gl.drawingBufferHeight) return;
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      if (info && !/OpenGL/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))) return finish(null);
      finish({worldId: world.id, worldName: world.title || world.id});
    };
    const attach = () => {
      const scene = globalThis.canvas;
      if (!globalThis.game?.ready || !scene?.ready || !scene.scene) return;
      if (globalThis.game.world?.id !== expected) return finish(null);
      const current = scene.app?.renderer;
      if (current === renderer || !current?.on || !current.off) return;
      renderer?.off("postrender", frame);
      renderer = current;
      renderer.on("postrender", frame);
    };
    const poll = setInterval(attach, 500);
    const timeout = setTimeout(() => finish(null), 300000);
    attach();
  })`;
}

// Resume only a game belonging to the saved server. Never carry credentials,
// query parameters or fragments into a restart or its command line.
export function recoveryGameUrl(savedUrl: string, currentUrl: string) {
  try {
    const saved = new URL(savedUrl);
    const current = new URL(currentUrl);
    if (
      !["http:", "https:"].includes(current.protocol) ||
      current.username ||
      current.password ||
      !/\/game\/?$/.test(current.pathname)
    )
      return null;
    const hosted = getHostedServiceFromUrl(saved.href);
    if (
      current.origin !== saved.origin &&
      !(
        hosted &&
        current.protocol === "https:" &&
        isHostedGameServerUrl(current.href, hosted) &&
        !isHostedGameServerUrl(saved.href, hosted)
      )
    )
      return null;
    return current.origin + current.pathname;
  } catch {
    return null;
  }
}

// Only the process explicitly relaunched with this nonce may consume the handoff.
// A later normal launch discards it, including after a cancelled or failed restart.
export function saveRecoveryTarget(directory: string, target: RecoveryTarget) {
  const token = randomUUID();
  const file = path.join(directory, "graphics-recovery.json");
  fs.writeFileSync(file, JSON.stringify({ ...target, token }), { mode: 0o600 });
  return token;
}

export function takeRecoveryTarget(
  directory: string,
  token: string,
): RecoveryTarget | null {
  const file = path.join(directory, "graphics-recovery.json");
  if (!fs.existsSync(file)) return null;
  try {
    if (!token) return null;
    const parsed = resumeSchema.safeParse(
      JSON.parse(fs.readFileSync(file, "utf8")),
    );
    return parsed.success && parsed.data.token === token ? parsed.data : null;
  } finally {
    fs.unlinkSync(file);
  }
}

// Probe Foundry's existing Pixi context. Creating our own WebGL context would
// measure a different canvas, and a world with the canvas disabled is healthy.
export const lostCanvasScript = `(() => {
  const sceneCanvas = globalThis.canvas;
  const gl = sceneCanvas?.app?.renderer?.gl;
  return gl?.isContextLost?.() === true &&
    globalThis.game?.settings?.get?.("core", "noCanvas") !== true;
})()`;

export function isGraphicsCrash(details: { type: string; reason: string }) {
  return (
    details.type === "GPU" &&
    (details.reason === "crashed" || details.reason === "abnormal-exit")
  );
}

// Electron may replace the GPU before Pixi finishes creating the scene. Give
// Foundry time to expose its context and to recover transient losses on its own.
export async function confirmLostCanvas(
  probe: () => Promise<boolean>,
  stillInWorld: () => boolean,
  wait = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
) {
  let previousLoss = false;
  for (const delay of [1000, 2500, 2500, 4000, 4000]) {
    await wait(delay);
    if (!stillInWorld()) return false;
    const lost = await probe().catch(() => false);
    if (!stillInWorld()) return false;
    if (lost && previousLoss) return true;
    previousLoss = lost;
  }
  return false;
}

export const recoveryNotice =
  "The graphics process stopped drawing the map. VE restarted with OpenGL. Once the map renders successfully, VE can remember this choice for this world on this PC.";

export const rememberedNotice =
  "VE is opening this world with OpenGL because its map previously stopped drawing with standard graphics. You can try standard graphics again in this server’s settings.";

export function noticeScript(message: string) {
  return `(() => {
    const id = "ve-graphics-recovery-notice";
    document.getElementById(id)?.remove();
    const banner = document.createElement("aside");
    banner.id = id;
    banner.setAttribute("aria-label", "Graphics recovery");
    Object.assign(banner.style, {position:"fixed", bottom:"1rem", left:"50%", transform:"translateX(-50%)",
      zIndex:"2147483647", width:"min(34rem, 90vw)", boxSizing:"border-box", display:"flex", alignItems:"center",
      gap:"1rem", padding:"0.8rem 1rem", color:"#fff", background:"#20242b", border:"1px solid #8395a7",
      borderRadius:"6px", font:"14px/1.5 system-ui", boxShadow:"0 2px 12px #0008"});
    const text = document.createElement("span");
    text.setAttribute("role", "status");
    text.textContent = ${JSON.stringify(message)};
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "Dismiss";
    dismiss.style.cssText = "width:auto;flex:none;padding:0.3rem 0.6rem;color:#fff;background:#303844;border:1px solid #aab4c0;border-radius:4px;cursor:pointer";
    dismiss.addEventListener("click", () => banner.remove());
    banner.append(text, dismiss);
    document.body.append(banner);
  })()`;
}
