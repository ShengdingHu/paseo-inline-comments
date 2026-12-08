import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RenderedMath } from "../shared/contracts";

const INLINE_MATH_RE = /(?<!\\)\$(?!\$)([^\n$]+?)(?<!\\)\$/g;
const DISPLAY_MATH_RE = /\$\$([\s\S]+?)\$\$/g;
const CODE_FENCE_RE = /```[\s\S]*?```|`[^`\n]+`/g;

export function mathAssetKey(expression: string, display: boolean): string {
  return `${display ? "D" : "I"}:${expression.trim()}`;
}

function extractExpressions(markdown: string): Array<{ expression: string; display: boolean }> {
  const stripped = markdown.replace(CODE_FENCE_RE, (m) => " ".repeat(m.length));
  const found: Array<{ expression: string; display: boolean }> = [];
  const seen = new Set<string>();

  const add = (expr: string, display: boolean) => {
    const clean = expr.trim();
    if (!clean || clean.length > 600) return;
    const key = mathAssetKey(clean, display);
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ expression: clean, display });
  };

  let match: RegExpExecArray | null;
  DISPLAY_MATH_RE.lastIndex = 0;
  while ((match = DISPLAY_MATH_RE.exec(stripped)) !== null) {
    add(match[1], true);
  }
  const withoutDisplay = stripped.replace(DISPLAY_MATH_RE, " ");
  INLINE_MATH_RE.lastIndex = 0;
  while ((match = INLINE_MATH_RE.exec(withoutDisplay)) !== null) {
    const inner = match[1].trim();
    if (/^\d+(?:\.\d+)?$/.test(inner)) continue;
    add(inner, false);
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* Persistent local WS bridge to Paseo daemon for cross-plugin RPCs   */
/* ------------------------------------------------------------------ */

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let ws: WebSocket | null = null;
let connectPromise: Promise<WebSocket> | null = null;
const pending = new Map<string, PendingCall>();

function rejectAllPending(err: Error): void {
  for (const [id, call] of pending) {
    clearTimeout(call.timer);
    call.reject(err);
    pending.delete(id);
  }
}

async function ensureDaemonWs(): Promise<WebSocket> {
  if (ws && ws.readyState === WebSocket.OPEN) return ws;
  if (connectPromise) return connectPromise;

  connectPromise = (async () => {
    const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
    const [pidRaw, credRaw] = await Promise.all([
      readFile(join(home, "paseo.pid"), "utf8"),
      readFile(join(home, "local-credential"), "utf8"),
    ]);
    const pidInfo = JSON.parse(pidRaw) as { listen?: string };
    const listen = pidInfo.listen || "127.0.0.1:6767";
    const token = credRaw.trim();

    return new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(`ws://${listen}/ws`);
      let ready = false;
      const handshakeTimer = setTimeout(() => {
        if (!ready) {
          try {
            socket.close();
          } catch {
            // ignore
          }
          reject(new Error("Paseo WS handshake timeout"));
        }
      }, 4000);

      socket.onopen = () => {
        socket.send(
          JSON.stringify({
            type: "hello",
            clientId: "cid_inline_comments_math_bridge",
            clientType: "cli",
            protocolVersion: 1,
            auth: { kind: "localCredential", token },
            capabilities: {},
            appVersion: "0.20.1",
          }),
        );
      };

      socket.onmessage = (ev) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (msg.type === "hello_error" || msg.type === "error") {
          if (!ready) {
            clearTimeout(handshakeTimer);
            reject(new Error(JSON.stringify(msg)));
          }
          return;
        }
        if (msg.type !== "session" || !msg.message || typeof msg.message !== "object") return;
        const inner = msg.message as Record<string, unknown>;

        if (!ready && inner.type === "status") {
          const payload = inner.payload as Record<string, unknown> | undefined;
          if (payload?.status === "server_info") {
            ready = true;
            clearTimeout(handshakeTimer);
            ws = socket;
            resolve(socket);
            return;
          }
        }

        if (inner.type === "plugin.rpc.invoke.response") {
          const payload = (inner.payload as Record<string, unknown> | undefined) ?? inner;
          const reqId = typeof payload.requestId === "string" ? payload.requestId : null;
          if (!reqId) return;
          const call = pending.get(reqId);
          if (!call) return;
          pending.delete(reqId);
          clearTimeout(call.timer);
          if (payload.error) {
            call.reject(new Error(String(payload.error)));
          } else {
            call.resolve(payload.output);
          }
        } else if (inner.type === "error") {
          const payload = (inner.payload as Record<string, unknown> | undefined) ?? inner;
          const reqId = typeof payload.requestId === "string" ? payload.requestId : null;
          if (reqId && pending.has(reqId)) {
            const call = pending.get(reqId)!;
            pending.delete(reqId);
            clearTimeout(call.timer);
            call.reject(new Error(String(payload.message ?? "RPC error")));
          }
        }
      };

      socket.onerror = () => {
        if (!ready) {
          clearTimeout(handshakeTimer);
          reject(new Error("Paseo WS connection error"));
        }
      };

      socket.onclose = () => {
        if (ws === socket) ws = null;
        if (!ready) {
          clearTimeout(handshakeTimer);
          reject(new Error("Paseo WS closed during handshake"));
        }
        rejectAllPending(new Error("Paseo WS closed"));
      };
    });
  })().finally(() => {
    connectPromise = null;
  });

  return connectPromise;
}

async function invokeSiblingPluginRpc(
  pluginId: string,
  method: string,
  input: unknown,
): Promise<unknown> {
  const socket = await ensureDaemonWs();
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error(`RPC timeout: ${pluginId}.${method}`));
    }, 10_000);
    pending.set(requestId, { resolve, reject, timer });
    socket.send(
      JSON.stringify({
        type: "session",
        message: {
          type: "plugin.rpc.invoke.request",
          requestId,
          pluginId,
          method,
          input,
        },
      }),
    );
  });
}

export function closeMathBridge(): void {
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }
  rejectAllPending(new Error("Math bridge closed"));
}

const cache = new Map<string, RenderedMath | null>();
const MAX_FORMULAS_PER_THREAD = 160;
const MATH_RPC_CONCURRENCY = 4;

/**
 * Render LaTeX expressions by invoking the sibling `advanced-markdown` plugin's
 * `advanced-markdown.math.render` RPC over Paseo's local daemon WebSocket.
 * Uses bounded concurrency so we never trip advanced-markdown's in-flight busy cap,
 * and never caches transient busy/unavailable errors.
 */
export async function renderMathAssetsForTexts(
  _paseo: unknown,
  texts: readonly string[],
  color = "#f4f4f5",
): Promise<Record<string, RenderedMath>> {
  const normColor = color.toLowerCase();
  const result: Record<string, RenderedMath> = {};
  const jobs: Array<{ key: string; cacheKey: string; expression: string; display: boolean }> = [];
  const queued = new Set<string>();

  for (const text of texts) {
    if (!text.includes("$")) continue;
    for (const item of extractExpressions(text)) {
      const key = mathAssetKey(item.expression, item.display);
      const cacheKey = `${normColor}|${key}`;
      if (queued.has(key)) continue;
      queued.add(key);
      if (cache.has(cacheKey)) {
        const hit = cache.get(cacheKey);
        if (hit) result[key] = hit;
      } else {
        jobs.push({ key, cacheKey, ...item });
      }
    }
  }

  if (jobs.length === 0) return result;

  const queue = jobs.slice(0, MAX_FORMULAS_PER_THREAD);
  let cursor = 0;

  const worker = async () => {
    while (cursor < queue.length) {
      const job = queue[cursor];
      cursor += 1;
      try {
        const rendered = (await invokeSiblingPluginRpc(
          "advanced-markdown",
          "advanced-markdown.math.render",
          {
            expression: job.expression,
            display: job.display,
            color: normColor,
            density: 2,
          },
        )) as
          | { ok: true; png: string; width: number; height: number; baseline: number }
          | { ok: false; reason?: string };
        if (rendered && rendered.ok) {
          const asset: RenderedMath = {
            png: rendered.png,
            width: rendered.width,
            height: rendered.height,
            baseline: rendered.baseline,
          };
          cache.set(job.cacheKey, asset);
          result[job.key] = asset;
        } else if (rendered?.reason === "invalid" || rendered?.reason === "too-large") {
          // Only cache permanent syntax/size rejections; never cache transient busy/failed errors
          cache.set(job.cacheKey, null);
        }
      } catch {
        // Do not permanently cache transient RPC errors
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(MATH_RPC_CONCURRENCY, queue.length) },
    () => worker(),
  );
  await Promise.all(workers);

  return result;
}
