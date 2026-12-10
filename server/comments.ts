import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type {
  CommentAnchor,
  CommentMessage,
  CommentRuntimeStatus,
  CommentView,
  RenderedMath,
  MergeState,
} from "../shared/contracts";
import { cancelWaitingMerge, getMergeState, startMerge } from "./merge";
import { renderMathAssetsForTexts } from "./math";
import { promoteBackingAgentInPlace, stopBackingAgent } from "./daemon-bridge";
import * as store from "./store";
import type { CommentRecord } from "./store";

export type PaseoApi = PluginHandlerContext["paseo"];
type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
type TimelinePage = Awaited<ReturnType<AgentHandle["timeline"]["refetch"]>>;

export interface CommentChangeEvent {
  mainAgentId: string;
  commentId?: string;
  reason: "created" | "replied" | "resolved" | "deleted" | "updated" | "forked";
  at: number;
}

const listeners = new Set<(event: CommentChangeEvent) => void>();

export function onCommentChange(listener: (event: CommentChangeEvent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitChange(event: CommentChangeEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Ignore individual subscriber errors.
    }
  }
}

/* ------------------------------------------------------------------ */
/* Context Snapshot Construction                                       */
/* ------------------------------------------------------------------ */

const MAX_CONTEXT_BUDGET = 24_000;
const MAX_MESSAGE_CHARS = 4_000;
const CONTEXT_HEADER = "# 主对话前文上下文（截至被评论段落）";

function truncate(text: string, max: number): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

function normalizeForMatch(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

interface MainMessageUnit {
  role: "user" | "assistant";
  text: string;
}

async function fetchMainMessages(paseo: PaseoApi, mainAgentId: string): Promise<MainMessageUnit[]> {
  const page: TimelinePage = await paseo.agents.ref(mainAgentId).timeline.refetch({
    direction: "tail",
    limit: 160,
    projection: "canonical",
  });
  const units: MainMessageUnit[] = [];
  for (const entry of page.entries) {
    const item = entry.item;
    if (item.type === "user_message" && item.text.trim()) {
      units.push({ role: "user", text: item.text });
    } else if (item.type === "assistant_message" && item.text.trim()) {
      units.push({ role: "assistant", text: item.text });
    }
  }
  return units;
}

function buildAuthorContextAttachment(
  messages: MainMessageUnit[],
  anchor: CommentAnchor,
): string {
  const needle = normalizeForMatch(anchor.selectedText);
  const fingerprint = normalizeForMatch(anchor.messageFingerprint);

  let targetIndex = -1;
  if (fingerprint) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const norm = normalizeForMatch(messages[i].text);
      if (norm.includes(needle) && norm.includes(fingerprint.slice(0, 60))) {
        targetIndex = i;
        break;
      }
    }
  }
  if (targetIndex < 0 && needle) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (normalizeForMatch(messages[i].text).includes(needle)) {
        targetIndex = i;
        break;
      }
    }
  }

  const relevant = targetIndex >= 0 ? messages.slice(0, targetIndex + 1) : messages;
  const targetMsg = targetIndex >= 0 ? messages[targetIndex] : null;

  const priorMessages = targetIndex >= 0 ? relevant.slice(0, targetIndex) : relevant;
  const renderedPrior: string[] = [];
  let used = 0;
  const targetBudget = targetMsg ? Math.min(targetMsg.text.length, 8_000) : 0;
  const priorBudget = Math.max(4_000, MAX_CONTEXT_BUDGET - targetBudget);

  for (let i = priorMessages.length - 1; i >= 0; i -= 1) {
    const msg = priorMessages[i];
    const label = msg.role === "user" ? "用户" : "作者（你）";
    const block = `### ${label}\n${truncate(msg.text, MAX_MESSAGE_CHARS)}`;
    if (used + block.length > priorBudget && renderedPrior.length > 0) break;
    used += block.length;
    renderedPrior.unshift(block);
  }

  const sections: string[] = [];
  sections.push(CONTEXT_HEADER);
  if (renderedPrior.length > 0) {
    sections.push(renderedPrior.join("\n\n"));
  } else {
    sections.push("（无更早的前文消息）");
  }

  if (targetMsg) {
    const label = targetMsg.role === "user" ? "用户原话" : "作者（你）写的完整回复";
    sections.push(`# 被评论消息全文（${label}）\n${truncate(targetMsg.text, 8_000)}`);
  }

  const snippetContext = [
    anchor.prefix ? `前文片段: …${anchor.prefix}` : "",
    `选中句子: 「${anchor.selectedText}」`,
    anchor.suffix ? `后文片段: ${anchor.suffix}…` : "",
  ]
    .filter(Boolean)
    .join("\n");

  sections.push(`# 用户划词锚点\n${snippetContext}`);
  return sections.join("\n\n");
}

function buildAuthorSystemPrompt(anchor: CommentAnchor): string {
  return [
    "你正在以「文档作者」的身份回复读者在你的回复正文上留下的一条划词批注（类似飞书文档评论）。",
    "背景：附件《主对话上下文.md》包含了截至该段落为止的完整对话上下文，以及包含被划词句子的完整原文。",
    `读者划中的句子是：「${truncate(anchor.selectedText, 400)}」。`,
    "回复原则：",
    "1. 直接以作者视角回应这条评论——解释意图、补充细节、修正错误或回应质疑，无需复述整篇原文。",
    "2. 紧扣被划中的句子和前文上下文，回答简洁清晰、重点突出。",
    "3. 这是一条原地挂在评论下方的轻量讨论线程：除非读者明确要求改文件或执行命令，否则不要修改工作区文件。",
    "4. 使用与读者评论相同的语言回复。",
  ].join("\n");
}

/**
 * Strip the synthetic quote header and any inlined context attachment appended to the
 * initial user_message by providers (such as Antigravity ACP) so the comment drawer shows
 * only the user's actual comment.
 */
function cleanInitialUserMessage(text: string, fallback: string): string {
  let s = text;
  const ctxIdx = s.indexOf(CONTEXT_HEADER);
  if (ctxIdx >= 0) {
    s = s.slice(0, ctxIdx);
  }
  s = s.replace(/^>\s*划词引用：[^\n]*\n+/, "");
  const cleaned = s.trim();
  return cleaned || fallback;
}

/* ------------------------------------------------------------------ */
/* View & Thread Hydration                                             */
/* ------------------------------------------------------------------ */

function runtimeStatusOf(status: string | undefined, archivedAt?: string | null): CommentRuntimeStatus {
  if (archivedAt) return "closed";
  switch (status) {
    case "initializing":
    case "idle":
    case "running":
    case "error":
    case "closed":
      return status;
    default:
      return "idle";
  }
}

async function hydrateComment(paseo: PaseoApi, record: CommentRecord): Promise<CommentView> {
  let runtimeStatus: CommentRuntimeStatus = "idle";
  let replyCount = 0;
  let lastReplyPreview: string | null = null;

  try {
    const ref = paseo.agents.ref(record.backingAgentId);
    const snap = await ref.refresh().catch(() => null);
    if (!snap) {
      runtimeStatus = "closed";
    } else {
      runtimeStatus = runtimeStatusOf(snap.agent.status, snap.agent.archivedAt);
    }

    const page = await ref.timeline
      .refetch({ direction: "tail", limit: 60, projection: "canonical" })
      .catch(() => null);
    if (page) {
      for (const entry of page.entries) {
        if (entry.item.type === "assistant_message" && entry.item.text.trim()) {
          replyCount += 1;
          lastReplyPreview = truncate(entry.item.text.replace(/\s+/g, " "), 140);
        }
      }
    }
  } catch {
    runtimeStatus = "closed";
  }

  return {
    id: record.id,
    mainAgentId: record.mainAgentId,
    workspaceId: record.workspaceId,
    backingAgentId: record.backingAgentId,
    forkedAgentId: record.forkedAgentId ?? null,
    anchor: record.anchor,
    initialComment: record.initialComment,
    status: record.status,
    runtimeStatus,
    replyCount,
    lastReplyPreview,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export async function getCommentThread(
  paseo: PaseoApi,
  commentId: string,
  mathColor?: string,
): Promise<{
  comment: CommentView;
  messages: CommentMessage[];
  running: boolean;
  merge: MergeState;
  mathAssets: Record<string, RenderedMath>;
}> {
  await store.ensureLoaded();
  const record = store.getComment(commentId);
  if (!record) throw new Error("评论不存在");

  const ref = paseo.agents.ref(record.backingAgentId);
  const [snap, page] = await Promise.all([
    ref.refresh().catch(() => null),
    ref.timeline.refetch({ direction: "tail", limit: 120, projection: "canonical" }).catch(() => null),
  ]);

  const runtimeStatus = !snap
    ? "closed"
    : runtimeStatusOf(snap.agent.status, snap.agent.archivedAt);

  const messages: CommentMessage[] = [];
  let sawUser = false;
  let replyCount = 0;
  let lastReplyPreview: string | null = null;

  if (page) {
    for (const entry of page.entries) {
      const item = entry.item;
      if (item.type === "user_message" && item.text.trim()) {
        const text = !sawUser
          ? cleanInitialUserMessage(item.text, record.initialComment)
          : item.text.trim();
        sawUser = true;
        messages.push({
          key: `seq:${entry.seqStart}`,
          role: "user",
          text,
        });
      } else if (item.type === "assistant_message" && item.text.trim()) {
        replyCount += 1;
        lastReplyPreview = truncate(item.text.replace(/\s+/g, " "), 140);
        messages.push({
          key: `seq:${entry.seqStart}`,
          role: "assistant",
          text: item.text,
        });
      } else if (item.type === "error" && item.message) {
        messages.push({
          key: `seq:${entry.seqStart}`,
          role: "error",
          text: item.message,
        });
      }
    }
  }

  if (!sawUser && record.initialComment) {
    messages.unshift({
      key: "initial-comment",
      role: "user",
      text: record.initialComment,
    });
  }

  const comment: CommentView = {
    id: record.id,
    mainAgentId: record.mainAgentId,
    workspaceId: record.workspaceId,
    backingAgentId: record.backingAgentId,
    forkedAgentId: record.forkedAgentId ?? null,
    anchor: record.anchor,
    initialComment: record.initialComment,
    status: record.status,
    runtimeStatus,
    replyCount,
    lastReplyPreview,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };

  const assistantTexts = messages.filter((m) => m.role === "assistant").map((m) => m.text);
  const mathAssets = await renderMathAssetsForTexts(paseo, assistantTexts, mathColor).catch(() => ({}));

  return {
    comment,
    merge: getMergeState(store.getComment(commentId) ?? record),
    messages,
    running: runtimeStatus === "running" || runtimeStatus === "initializing",
    mathAssets,
  };
}

/* ------------------------------------------------------------------ */
/* Operations                                                          */
/* ------------------------------------------------------------------ */

export async function listComments(paseo: PaseoApi, mainAgentId: string): Promise<CommentView[]> {
  await store.ensureLoaded();
  const list = store.listByMainAgent(mainAgentId);
  return Promise.all(list.map((record) => hydrateComment(paseo, record)));
}

export async function createComment(
  paseo: PaseoApi,
  input: { mainAgentId: string; anchor: CommentAnchor; comment: string },
): Promise<CommentView> {
  await store.ensureLoaded();

  const mainSnap = await paseo.agents.ref(input.mainAgentId).refresh();
  if (!mainSnap) {
    throw new Error("主会话不存在或已不可用");
  }
  const main = mainSnap.agent;
  if (!main.workspaceId) {
    throw new Error("主会话缺少所属 workspace，无法创建评论线程");
  }

  const messages = await fetchMainMessages(paseo, input.mainAgentId).catch(() => []);
  const contextMarkdown = buildAuthorContextAttachment(messages, input.anchor);
  const systemPrompt = buildAuthorSystemPrompt(input.anchor);

  const commentId = store.newCommentId();
  const provider = main.provider;
  const model = main.model ?? "";
  const providerSpec = model ? `${provider}/${model}` : provider;

  const firstPrompt = [
    `> 划词引用：「${truncate(input.anchor.selectedText, 600)}」`,
    "",
    input.comment,
  ].join("\n");

  const now = Date.now();
  const title = `[评论] ${truncate(input.anchor.selectedText.replace(/\s+/g, " "), 36)}`;

  const handle = await paseo.workspaces.ref(main.workspaceId).agents.create({
    config: {
      provider: providerSpec,
      ...(main.thinkingOptionId ? { thinkingOptionId: main.thinkingOptionId } : {}),
      systemPrompt,
    },
    title,
    prompt: firstPrompt,
    background: true,
    attachments: [
      {
        type: "text",
        mimeType: "text/plain",
        title: "主对话上下文.md",
        text: contextMarkdown,
      },
    ],
    labels: {
      "inline-comment": "1",
      "inline-comment.id": commentId,
      "inline-comment.main": input.mainAgentId,
    },
    metadata: {
      "inlineComments.commentId": commentId,
      "inlineComments.mainAgentId": input.mainAgentId,
      "inlineComments.selectedText": truncate(input.anchor.selectedText, 240),
    },
  });

  const record: CommentRecord = {
    id: commentId,
    mainAgentId: input.mainAgentId,
    workspaceId: main.workspaceId,
    backingAgentId: handle.id,
    provider,
    model,
    anchor: input.anchor,
    initialComment: input.comment,
    status: "open",
    createdAt: now,
    updatedAt: now,
  };
  store.upsertComment(record);

  emitChange({
    mainAgentId: input.mainAgentId,
    commentId,
    reason: "created",
    at: now,
  });

  return {
    id: record.id,
    mainAgentId: record.mainAgentId,
    workspaceId: record.workspaceId,
    backingAgentId: record.backingAgentId,
    forkedAgentId: null,
    anchor: record.anchor,
    initialComment: record.initialComment,
    status: record.status,
    runtimeStatus: "running",
    replyCount: 0,
    lastReplyPreview: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Promote an inline comment into a real, visible Fork session in the Paseo sidebar
 * (linked under the main session via `paseo.parent-agent-id`).
 *
 * Preferred path (zero extra model turn): directly promote the comment's existing backing
 * provider session into a visible foreground session so all comment turns transfer verbatim
 * without re-prompting or re-reading context.
 *
 * Fallback path (only if the provider does not support native session import or has no
 * persistence handle yet): create a seeded child session without sending a re-understanding turn.
 */
export async function forkComment(
  paseo: PaseoApi,
  commentId: string,
): Promise<{ agentId: string; workspaceId: string; created: boolean }> {
  await store.ensureLoaded();
  const record = store.getComment(commentId);
  if (!record) throw new Error("评论不存在");

  // Reuse existing forked session if still live & unarchived
  if (record.forkedAgentId) {
    const existing = await paseo.agents.ref(record.forkedAgentId).refresh().catch(() => null);
    if (existing && !existing.agent.archivedAt) {
      return {
        agentId: record.forkedAgentId,
        workspaceId: record.workspaceId,
        created: false,
      };
    }
  }

  const title = `Fork · ${truncate(record.anchor.selectedText.replace(/\s+/g, " "), 36)}`;
  const forkLabels: Record<string, string> = {
    "inline-comment-fork": "1",
    "inline-comment.id": record.id,
    "inline-comment.main": record.mainAgentId,
    "paseo.parent-agent-id": record.mainAgentId,
  };

  // 1. Preferred zero-reprompt path: promote the existing comment session verbatim.
  const backingSnap = await paseo.agents.ref(record.backingAgentId).refresh().catch(() => null);
  const backing = backingSnap?.agent as
    | (NonNullable<typeof backingSnap>["agent"] & {
        persistence?: { provider?: string; sessionId?: string; nativeHandle?: string } | null;
      })
    | undefined;
  const providerHandleId =
    backing?.persistence?.sessionId ||
    backing?.persistence?.nativeHandle ||
    backing?.runtimeInfo?.sessionId ||
    null;

  // Detect whether the backing agent is currently mid-turn (still generating a reply).
  // Deleting/importing a live session interrupts its in-flight turn, so we record the
  // unanswered user prompt beforehand and automatically resume it on the promoted Fork
  // session right after promotion.
  const wasRunning =
    backing?.status === "running" || backing?.status === "initializing";
  let pendingUserPrompt: string | null = null;
  if (wasRunning) {
    try {
      const page = await paseo.agents
        .ref(record.backingAgentId)
        .timeline.refetch({ direction: "tail", limit: 40, projection: "canonical" });
      let lastUserText: string | null = null;
      let sawAssistantAfterLastUser = false;
      for (const entry of page.entries) {
        const item = entry.item;
        if (item.type === "user_message" && item.text.trim()) {
          lastUserText = item.text;
          sawAssistantAfterLastUser = false;
        } else if (item.type === "assistant_message" && item.text.trim()) {
          sawAssistantAfterLastUser = true;
        }
      }
      if (lastUserText && !sawAssistantAfterLastUser) {
        pendingUserPrompt = lastUserText;
      } else if (!lastUserText && record.initialComment) {
        pendingUserPrompt = [
          `> 划词引用：「${truncate(record.anchor.selectedText, 600)}」`,
          "",
          record.initialComment,
        ].join("\n");
      }
    } catch {
      pendingUserPrompt = record.initialComment || null;
    }
  }

  let promotedAgentId: string | null = null;
  if (backing && providerHandleId && backing.cwd) {
    try {
      const promoted = await promoteBackingAgentInPlace({
        backingAgentId: record.backingAgentId,
        provider: backing.provider || record.provider,
        providerHandleId,
        cwd: backing.cwd,
        workspaceId: record.workspaceId,
        title,
        labels: forkLabels,
      });
      promotedAgentId = promoted.agentId;

      // If the backing session was mid-turn when forked, check whether the imported
      // timeline already received the reply before close; if not, kick off the reply
      // automatically in the newly promoted Fork session.
      if (wasRunning && pendingUserPrompt) {
        try {
          const importedPage = await paseo.agents
            .ref(promotedAgentId)
            .timeline.refetch({ direction: "tail", limit: 20, projection: "canonical" })
            .catch(() => null);
          let hasCompletedReplyAfterLastUser = false;
          let importedHasLastUser = false;
          if (importedPage) {
            for (const entry of importedPage.entries) {
              const item = entry.item;
              if (item.type === "user_message" && item.text.trim()) {
                importedHasLastUser = true;
                hasCompletedReplyAfterLastUser = false;
              } else if (item.type === "assistant_message" && item.text.trim()) {
                hasCompletedReplyAfterLastUser = true;
              }
            }
          }
          if (!hasCompletedReplyAfterLastUser) {
            const resumePrompt = importedHasLastUser
              ? "请继续完成你刚才被中断的回复。"
              : pendingUserPrompt;
            await paseo.agents.ref(promotedAgentId).send(resumePrompt);
          }
        } catch (err) {
          console.warn("[paseo-inline-comments] failed to resume interrupted turn on forked session:", err);
        }
      }
    } catch (err) {
      console.warn(
        "[paseo-inline-comments] in-place fork promotion failed, falling back to new session:",
        err,
      );
    }
  }

  // 2. Fallback only when provider doesn't support native session import:
  //    create a fresh child session seeded with context; only send a turn if the comment
  //    was mid-reply when forked.
  if (!promotedAgentId) {
    const mainSnap = await paseo.agents.ref(record.mainAgentId).refresh().catch(() => null);
    const main = mainSnap?.agent;
    const provider = main?.provider ?? record.provider;
    const model = main?.model ?? record.model;
    const providerSpec = model ? `${provider}/${model}` : provider;

    const [mainMessages, thread] = await Promise.all([
      fetchMainMessages(paseo, record.mainAgentId).catch(() => []),
      getCommentThread(paseo, commentId).catch(() => null),
    ]);

    const contextMarkdown = buildAuthorContextAttachment(mainMessages, record.anchor);
    const commentLines: string[] = [
      `# 划词评论讨论记录`,
      "",
      `> 划词原文：「${record.anchor.selectedText}」`,
      "",
    ];
    for (const msg of thread?.messages ?? []) {
      const who = msg.role === "assistant" ? "作者" : msg.role === "user" ? "用户" : "错误";
      commentLines.push(`### ${who}\n${msg.text}`);
    }

    const handle = await paseo.workspaces.ref(record.workspaceId).agents.create({
      config: {
        provider: providerSpec,
        ...(main?.thinkingOptionId ? { thinkingOptionId: main.thinkingOptionId } : {}),
        systemPrompt: [
          contextMarkdown,
          "",
          commentLines.join("\n\n"),
        ].join("\n"),
      },
      title,
      parent: record.mainAgentId,
      ...(wasRunning && pendingUserPrompt ? { prompt: pendingUserPrompt } : {}),
      labels: {
        "inline-comment-fork": "1",
        "inline-comment.id": record.id,
        "inline-comment.main": record.mainAgentId,
      },
    });
    promotedAgentId = handle.id;

    try {
      await paseo.agents.ref(record.backingAgentId).archive();
    } catch {
      // best effort
    }
  }

  const now = Date.now();
  store.upsertComment({
    ...(store.getComment(commentId) ?? record),
    backingAgentId: promotedAgentId,
    forkedAgentId: promotedAgentId,
    updatedAt: now,
  });

  emitChange({
    mainAgentId: record.mainAgentId,
    commentId: record.id,
    reason: "forked",
    at: now,
  });

  return {
    agentId: promotedAgentId,
    workspaceId: record.workspaceId,
    created: true,
  };
}

export async function mergeComment(paseo: PaseoApi, commentId: string): Promise<void> {
  await store.ensureLoaded();
  const record = store.getComment(commentId);
  if (!record) throw new Error("评论不存在");
  startMerge(paseo, record, () => {
    emitChange({ mainAgentId: record.mainAgentId, commentId, reason: "updated", at: Date.now() });
  });
}

const sendingReplies = new Map<string, Promise<"send" | "interrupt">>();
const stoppingReplies = new Map<string, Promise<boolean>>();

export async function replyComment(
  paseo: PaseoApi,
  commentId: string,
  text: string,
  mergeAfterReply = false,
): Promise<{ ok: boolean; backingAgentId: string; behavior: "send" | "interrupt" }> {
  await store.ensureLoaded();
  const record = store.getComment(commentId);
  if (!record) throw new Error("评论不存在");

  if (sendingReplies.has(commentId) || stoppingReplies.has(commentId)) {
    throw new Error("正在发送或停止回复，请稍后再试");
  }
  const status = getMergeState(record).status;
  if (mergeAfterReply && (status === "waitingForReply" || status === "merging")) {
    throw new Error("这条评论正在合并");
  }

  cancelWaitingMerge(commentId);
  const ref = paseo.agents.ref(record.backingAgentId);
  const send = async (): Promise<"send" | "interrupt"> => {
    const snap = await ref.refresh();
    if (!snap || snap.agent.archivedAt) throw new Error("该评论背后的对话已关闭，无法继续追问");
    const busy = snap.agent.status === "running";
    await ref.send(text, busy ? { activeTurnBehavior: "interrupt" } : undefined);
    return busy ? "interrupt" : "send";
  };
  const sent = send();
  sendingReplies.set(commentId, sent);
  if (mergeAfterReply) {
    startMerge(paseo, record, () => {
      emitChange({ mainAgentId: record.mainAgentId, commentId, reason: "updated", at: Date.now() });
    }, { text, sent });
  }
  let behavior: "send" | "interrupt";
  try {
    behavior = await sent;
  } finally {
    sendingReplies.delete(commentId);
  }

  const now = Date.now();
  const current = store.getComment(commentId);
  if (current) store.upsertComment({ ...current, status: "open", updatedAt: now });

  emitChange({
    mainAgentId: record.mainAgentId,
    commentId: record.id,
    reason: "replied",
    at: now,
  });

  return { ok: true, backingAgentId: record.backingAgentId, behavior };
}

export async function setCommentResolved(
  paseo: PaseoApi,
  commentId: string,
  resolved: boolean,
): Promise<CommentView> {
  await store.ensureLoaded();
  const record = store.getComment(commentId);
  if (!record) throw new Error("评论不存在");

  const now = Date.now();
  const updated: CommentRecord = {
    ...record,
    status: resolved ? "resolved" : "open",
    updatedAt: now,
  };
  store.upsertComment(updated);

  emitChange({
    mainAgentId: record.mainAgentId,
    commentId: record.id,
    reason: "resolved",
    at: now,
  });

  return hydrateComment(paseo, updated);
}

export async function deleteComment(paseo: PaseoApi, commentId: string): Promise<void> {
  await store.ensureLoaded();
  const record = store.getComment(commentId);
  if (!record) return;

  // Only archive the hidden background agent; never archive a user-visible Forked session.
  if (!record.forkedAgentId || record.backingAgentId !== record.forkedAgentId) {
    try {
      await paseo.agents.ref(record.backingAgentId).archive();
    } catch {
      // Best effort archive.
    }
  }

  store.removeComment(commentId);

  emitChange({
    mainAgentId: record.mainAgentId,
    commentId: record.id,
    reason: "deleted",
    at: Date.now(),
  });
}

export async function cancelComment(commentId: string): Promise<boolean> {
  await store.ensureLoaded();
  const record = store.getComment(commentId);
  if (!record || record.forkedAgentId) throw new Error("评论已关闭或已转为 Fork 会话");
  const pending = stoppingReplies.get(commentId);
  if (pending) return pending;

  cancelWaitingMerge(commentId);
  const stop = async () => {
    // A quick click can precede the send acknowledgement. Stop the newly accepted turn.
    await sendingReplies.get(commentId)?.catch(() => undefined);
    return stopBackingAgent(record.backingAgentId);
  };
  const stopped = stop();
  stoppingReplies.set(commentId, stopped);
  try {
    return await stopped;
  } finally {
    stoppingReplies.delete(commentId);
    emitChange({ mainAgentId: record.mainAgentId, commentId, reason: "updated", at: Date.now() });
  }
}
