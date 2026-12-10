import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  commentsCancel,
  commentsCreate,
  commentsDelete,
  commentsEvents,
  commentsFork,
  commentsGetThread,
  commentsList,
  commentsMerge,
  commentsReply,
  commentsSetResolved,
} from "./shared/contracts";
import {
  cancelComment,
  createComment,
  deleteComment,
  forkComment,
  getCommentThread,
  listComments,
  mergeComment,
  onCommentChange,
  replyComment,
  setCommentResolved,
} from "./server/comments";
import { closeMathBridge } from "./server/math";
import { flushSave } from "./server/store";

export default function contribute(server: PluginServerContext) {
  server.handle(commentsList, async ({ mainAgentId }, { paseo }) => ({
    comments: await listComments(paseo, mainAgentId),
  }));

  server.handle(commentsGetThread, async ({ commentId, mathColor }, { paseo }) =>
    getCommentThread(paseo, commentId, mathColor),
  );

  server.handle(commentsCreate, async (input, { paseo }) => ({
    comment: await createComment(paseo, input),
  }));

  server.handle(commentsReply, async ({ commentId, text, mergeAfterReply }, { paseo }) =>
    replyComment(paseo, commentId, text, mergeAfterReply),
  );

  server.handle(commentsMerge, async ({ commentId }, { paseo }) => {
    await mergeComment(paseo, commentId);
    return { ok: true };
  });

  server.handle(commentsFork, async ({ commentId }, { paseo }) =>
    forkComment(paseo, commentId),
  );

  server.handle(commentsSetResolved, async ({ commentId, resolved }, { paseo }) => ({
    comment: await setCommentResolved(paseo, commentId, resolved),
  }));

  server.handle(commentsDelete, async ({ commentId }, { paseo }) => {
    await deleteComment(paseo, commentId);
    return { ok: true };
  });

  server.handle(commentsCancel, async ({ commentId }) => ({
    ok: true,
    running: await cancelComment(commentId),
  }));

  // Synchronous handler on purpose: returning a resolved Promise would end the subscription.
  server.handle(commentsEvents, (input, { push, signal }) => {
    const off = onCommentChange((event) => {
      if (input.mainAgentId && event.mainAgentId !== input.mainAgentId) return;
      void push(event).catch(() => undefined);
    });
    signal.addEventListener("abort", off, { once: true });
  });

  return () => {
    closeMathBridge();
    void flushSave().catch(() => undefined);
  };
}
