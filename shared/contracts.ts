import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/* ------------------------------------------------------------------ */
/* Shared Schemas                                                      */
/* ------------------------------------------------------------------ */

export const commentAnchorSchema = z.object({
  /** Exact text selected by the user. */
  selectedText: z.string().min(1).max(2000),
  /** Up to 48 chars immediately before the selection inside the message. */
  prefix: z.string().max(120).default(""),
  /** Up to 48 chars immediately after the selection inside the message. */
  suffix: z.string().max(120).default(""),
  /** Short normalized fingerprint of the message text for disambiguation. */
  messageFingerprint: z.string().max(240).default(""),
});
export type CommentAnchor = z.infer<typeof commentAnchorSchema>;

export const commentStatusSchema = z.enum(["open", "resolved"]);
export type CommentStatus = z.infer<typeof commentStatusSchema>;

export const commentRuntimeStatusSchema = z.enum([
  "initializing",
  "idle",
  "running",
  "error",
  "closed",
]);
export type CommentRuntimeStatus = z.infer<typeof commentRuntimeStatusSchema>;

export const commentMessageSchema = z.object({
  key: z.string(),
  role: z.enum(["user", "assistant", "error"]),
  text: z.string(),
});
export type CommentMessage = z.infer<typeof commentMessageSchema>;

export const renderedMathSchema = z.object({
  png: z.string(),
  width: z.number(),
  height: z.number(),
  baseline: z.number(),
});
export type RenderedMath = z.infer<typeof renderedMathSchema>;

export const commentViewSchema = z.object({
  id: z.string(),
  mainAgentId: z.string(),
  workspaceId: z.string(),
  backingAgentId: z.string(),
  forkedAgentId: z.string().nullable().default(null),
  anchor: commentAnchorSchema,
  initialComment: z.string(),
  status: commentStatusSchema,
  runtimeStatus: commentRuntimeStatusSchema,
  replyCount: z.number().int().nonnegative(),
  lastReplyPreview: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type CommentView = z.infer<typeof commentViewSchema>;

/* ------------------------------------------------------------------ */
/* RPC Definitions                                                     */
/* ------------------------------------------------------------------ */

export const commentsList = defineRpc({
  name: "inline-comments.list",
  input: z.object({
    mainAgentId: z.string().min(1),
  }),
  output: z.object({
    comments: z.array(commentViewSchema),
  }),
});

export const mergeStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("idle") }),
  z.object({ status: z.literal("waitingForReply") }),
  z.object({ status: z.literal("merging") }),
  z.object({ status: z.literal("sent") }),
  z.object({ status: z.literal("failed"), error: z.string() }),
]);
export type MergeState = z.infer<typeof mergeStateSchema>;

export const commentsMerge = defineRpc({
  name: "inline-comments.merge",
  input: z.object({ commentId: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});

export const commentsGetThread = defineRpc({
  name: "inline-comments.thread",
  input: z.object({
    commentId: z.string().min(1),
    mathColor: z.string().regex(/^#(?:[\da-f]{3}|[\da-f]{6})$/i).optional(),
  }),
  output: z.object({
    comment: commentViewSchema,
    messages: z.array(commentMessageSchema),
    running: z.boolean(),
    merge: mergeStateSchema,
    mathAssets: z.record(z.string(), renderedMathSchema).default({}),
  }),
});

export const commentsCreate = defineRpc({
  name: "inline-comments.create",
  input: z.object({
    mainAgentId: z.string().min(1),
    anchor: commentAnchorSchema,
    comment: z.string().trim().min(1).max(8000),
  }),
  output: z.object({
    comment: commentViewSchema,
  }),
});

export const commentsReply = defineRpc({
  name: "inline-comments.reply",
  input: z.object({
    commentId: z.string().min(1),
    text: z.string().trim().min(1).max(8000),
    mergeAfterReply: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    backingAgentId: z.string(),
    behavior: z.enum(["send", "interrupt"]),
  }),
});

export const commentsFork = defineRpc({
  name: "inline-comments.fork",
  input: z.object({
    commentId: z.string().min(1),
  }),
  output: z.object({
    agentId: z.string(),
    workspaceId: z.string(),
    created: z.boolean(),
  }),
});

export const commentsSetResolved = defineRpc({
  name: "inline-comments.set-resolved",
  input: z.object({
    commentId: z.string().min(1),
    resolved: z.boolean(),
  }),
  output: z.object({
    comment: commentViewSchema,
  }),
});

export const commentsDelete = defineRpc({
  name: "inline-comments.delete",
  input: z.object({
    commentId: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const commentsCancel = defineRpc({
  name: "inline-comments.cancel",
  input: z.object({
    commentId: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    running: z.boolean(),
  }),
});

/* ------------------------------------------------------------------ */
/* Subscriptions                                                       */
/* ------------------------------------------------------------------ */

export const commentsEvents = defineSubscription({
  name: "inline-comments.events",
  input: z.object({
    mainAgentId: z.string().min(1).optional(),
  }),
  event: z.object({
    mainAgentId: z.string(),
    commentId: z.string().optional(),
    reason: z.enum(["created", "replied", "resolved", "deleted", "updated", "forked"]),
    at: z.number(),
  }),
});
