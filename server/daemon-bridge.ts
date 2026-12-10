import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  accept: (inner: Record<string, unknown>) => { ok: true; value: unknown } | { ok: false; error: string } | null;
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

export async function ensureDaemonWs(): Promise<WebSocket> {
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
            clientId: "cid_inline_comments_bridge",
            clientType: "cli",
            protocolVersion: 1,
            auth: { kind: "localCredential", token },
            capabilities: {},
            appVersion: "0.20.2",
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

        const payload = (inner.payload as Record<string, unknown> | undefined) ?? inner;
        const reqId = typeof payload.requestId === "string" ? payload.requestId : null;
        if (!reqId) return;
        const call = pending.get(reqId);
        if (!call) return;

        if (inner.type === "rpc_error" || inner.type === "error") {
          pending.delete(reqId);
          clearTimeout(call.timer);
          call.reject(new Error(String(payload.error ?? payload.message ?? "Daemon RPC error")));
          return;
        }

        const decision = call.accept(inner);
        if (decision === null) return;
        pending.delete(reqId);
        clearTimeout(call.timer);
        if (decision.ok) {
          call.resolve(decision.value);
        } else {
          call.reject(new Error(decision.error));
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

export async function sendDaemonRequest<T = unknown>(
  message: Record<string, unknown>,
  accept: PendingCall["accept"],
  timeoutMs = 15_000,
): Promise<T> {
  const socket = await ensureDaemonWs();
  const requestId = randomUUID();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error(`Daemon request timeout: ${String(message.type)}`));
    }, timeoutMs);
    pending.set(requestId, {
      resolve: resolve as (v: unknown) => void,
      reject,
      timer,
      accept,
    });
    socket.send(
      JSON.stringify({
        type: "session",
        message: {
          ...message,
          requestId,
        },
      }),
    );
  });
}

export function stopBackingAgent(agentId: string): Promise<boolean> {
  return sendDaemonRequest(
    { type: "cancel_agent_request", agentId },
    (inner) => {
      if (inner.type !== "cancel_agent_response") return null;
      const payload = inner.payload as { agentId: string; error?: string; agent?: { status: string } };
      if (payload.error) return { ok: false, error: payload.error };
      if (payload.agentId !== agentId) return { ok: false, error: "停止请求返回了其他会话" };
      return { ok: true, value: payload.agent?.status === "running" || payload.agent?.status === "initializing" };
    },
  );
}

export async function invokeSiblingPluginRpc(
  pluginId: string,
  method: string,
  input: unknown,
  timeoutMs = 10_000,
): Promise<unknown> {
  return sendDaemonRequest(
    {
      type: "plugin.rpc.invoke.request",
      pluginId,
      method,
      input,
    },
    (inner) => {
      if (inner.type !== "plugin.rpc.invoke.response") return null;
      const payload = (inner.payload as Record<string, unknown> | undefined) ?? inner;
      if (payload.error) return { ok: false, error: String(payload.error) };
      return { ok: true, value: payload.output };
    },
    timeoutMs,
  );
}

/**
 * Promote a hidden background comment agent into a visible sidebar session in place
 * (without creating a fresh session or sending any new model turn).
 *
 * Uses Paseo's native session import flow:
 *  1) Deletes the hidden background Paseo registry wrapper (native provider session stays intact).
 *  2) Imports that exact provider session as a visible foreground agent in the same workspace,
 *     replaying all existing turns verbatim with zero new model calls.
 *  3) Sets the Fork title and parent/comment labels.
 */
export async function promoteBackingAgentInPlace(input: {
  backingAgentId: string;
  provider: string;
  providerHandleId: string;
  cwd: string;
  workspaceId: string;
  title: string;
  labels: Record<string, string>;
}): Promise<{ agentId: string }> {
  // 1. Delete the background agent wrapper (keeps provider's native session untouched)
  await sendDaemonRequest(
    {
      type: "delete_agent_request",
      agentId: input.backingAgentId,
    },
    (inner) => {
      if (inner.type !== "agent_deleted") return null;
      return { ok: true, value: true };
    },
    20_000,
  );

  // 2. Import the exact provider session as a foreground (non-background) agent
  const imported = await sendDaemonRequest<{ agentId: string }>(
    {
      type: "import_agent_request",
      providerId: input.provider,
      providerHandleId: input.providerHandleId,
      cwd: input.cwd,
      workspaceId: input.workspaceId,
      labels: input.labels,
    },
    (inner) => {
      if (inner.type !== "status") return null;
      const payload = (inner.payload as Record<string, unknown> | undefined) ?? {};
      if (payload.status === "agent_resumed" && typeof payload.agentId === "string") {
        return { ok: true, value: { agentId: payload.agentId } };
      }
      if (payload.status === "agent_create_failed") {
        return { ok: false, error: String(payload.error ?? "import_agent_request failed") };
      }
      return null;
    },
    30_000,
  );

  // 3. Apply the clean Fork title (best-effort)
  await sendDaemonRequest(
    {
      type: "update_agent_request",
      agentId: imported.agentId,
      name: input.title,
      labels: input.labels,
    },
    (inner) => {
      if (inner.type !== "update_agent_response") return null;
      const payload = (inner.payload as Record<string, unknown> | undefined) ?? {};
      if (payload.accepted === false) {
        return { ok: false, error: String(payload.error ?? "update_agent_request rejected") };
      }
      return { ok: true, value: true };
    },
    10_000,
  ).catch(() => undefined);

  return imported;
}

export function closeDaemonBridge(): void {
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }
  rejectAllPending(new Error("Daemon bridge closed"));
}
