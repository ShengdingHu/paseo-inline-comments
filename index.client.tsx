import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import {
  commentsCancel,
  commentsCreate,
  commentsDelete,
  commentsEvents,
  commentsFork,
  commentsGetThread,
  commentsList,
  commentsReply,
  commentsSetResolved,
} from "./shared/contracts";
import {
  installInlineCommentOverlay,
  type InlineCommentOverlayController,
} from "./client/web-overlay";

interface AgentLike {
  id: string;
  workspaceId?: string | null;
  background?: boolean;
  archivedAt?: string | null;
  labels?: Record<string, string>;
}

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];
  const pills = new Map<string, PluginButtonRegistration>();
  const knownAgents = new Set<string>();
  let disposed = false;
  let overlay: InlineCommentOverlayController | null = null;

  const removePill = (agentId: string) => {
    pills.get(agentId)?.remove();
    pills.delete(agentId);
  };

  const trackAgent = (agent: AgentLike) => {
    if (disposed) return;
    knownAgents.add(agent.id);

    if (
      !agent.workspaceId ||
      agent.background ||
      agent.archivedAt ||
      agent.labels?.["inline-comment"] ||
      agent.labels?.sidekick
    ) {
      removePill(agent.id);
      return;
    }
    if (pills.has(agent.id) || Platform.OS !== "web") return;
    try {
      const reg = client.addComposerPill({
        id: "inline-comments",
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        button: {
          title: "划词评论（页内侧边栏）",
          icon: "MessageSquareText",
          label: "评论",
          behavior: {
            kind: "action",
            onPress() {
              overlay?.openDrawer(agent.id);
            },
          },
        },
      });
      pills.set(agent.id, reg);
    } catch {
      // Ignore agents without a composer pill host.
    }
  };

  void client.paseo.agents
    .list({})
    .then((listing) => {
      for (const entry of listing.entries) trackAgent(entry.agent);
    })
    .catch(() => undefined);

  if (typeof client.paseo?.agents?.subscribe === "function") {
    cleanups.push(
      client.paseo.agents.subscribe((update) => {
        if (update.kind === "remove") {
          knownAgents.delete(update.agentId);
          removePill(update.agentId);
        } else {
          trackAgent(update.agent);
        }
      }),
    );
  }

  // Command Center shortcut opens the in-place floating drawer (never a separate page).
  cleanups.push(
    client.addCommandCenterItem({
      id: "inline-comments-open",
      title: "划词评论：展开侧边栏",
      icon: "MessageSquareText",
      keywords: ["comment", "comments", "annotation", "feishu", "评论", "批注", "划词"],
      context: "agent",
      onSelect({ agent }) {
        overlay?.openDrawer(agent.id);
      },
    }),
  );

  if (Platform.OS === "web") {
    const changeListeners = new Set<(mainAgentId: string) => void>();
    const unsubscribeEvents = client.subscribe(commentsEvents, {}, (event) => {
      for (const listener of changeListeners) {
        try {
          listener(event.mainAgentId);
        } catch {
          // ignore
        }
      }
    });
    cleanups.push(unsubscribeEvents);

    const resolveFallbackAgentId = (): string | null => {
      try {
        const focused = client.composers({ focused: true });
        if (focused[0]?.agentId) return focused[0].agentId;
        const all = client.composers({});
        if (all[0]?.agentId) return all[0].agentId;
      } catch {
        // ignore
      }
      return null;
    };

    overlay = installInlineCommentOverlay({
      async loadComments(mainAgentId) {
        const res = await client.rpc(commentsList, { mainAgentId });
        return res.comments;
      },
      async getThread(commentId, mathColor) {
        return client.rpc(commentsGetThread, { commentId, ...(mathColor ? { mathColor } : {}) });
      },
      async createComment(mainAgentId, anchor, comment) {
        const res = await client.rpc(commentsCreate, { mainAgentId, anchor, comment });
        return res.comment;
      },
      async replyComment(commentId, text) {
        await client.rpc(commentsReply, { commentId, text });
      },
      async forkComment(commentId) {
        return client.rpc(commentsFork, { commentId });
      },
      async openAgent(agentId, workspaceId) {
        // 1. Try Paseo 0.20+ workspaceLayout API (opens/focuses the agent tab directly in-app)
        try {
          const layout = (
            client as unknown as {
              workspaceLayout?: (id: string) => {
                open?: (
                  target: { panelId: string; params?: Record<string, string> },
                  opts?: { intent?: "reveal" | "background" | "new" },
                ) => unknown;
              };
            }
          ).workspaceLayout?.(workspaceId);
          if (layout && typeof layout.open === "function") {
            layout.open({ panelId: "paseo/agent", params: { agentId } }, { intent: "reveal" });
            return true;
          }
        } catch {
          // Fall through to deep link / DOM click fallback
        }
        // 2. Try Paseo deep link
        try {
          await openExternalUrl(`paseo://agent/${agentId}`);
          return true;
        } catch {
          return false;
        }
      },
      async setResolved(commentId, resolved) {
        const res = await client.rpc(commentsSetResolved, { commentId, resolved });
        return res.comment;
      },
      async deleteComment(commentId) {
        await client.rpc(commentsDelete, { commentId });
      },
      async cancelComment(commentId) {
        await client.rpc(commentsCancel, { commentId });
      },
      subscribeChanges(listener) {
        changeListeners.add(listener);
        return () => {
          changeListeners.delete(listener);
        };
      },
      resolveFallbackAgentId,
      isKnownAgentId: (id) => knownAgents.has(id),
    });
    cleanups.push(() => overlay?.dispose());
  }

  return () => {
    disposed = true;
    for (const id of [...pills.keys()]) removePill(id);
    for (const dispose of cleanups) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }
    overlay = null;
  };
}
