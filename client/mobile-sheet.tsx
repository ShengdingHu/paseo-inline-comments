import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Markdown, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { CommentAnchor, CommentView } from "../shared/contracts";
import type { CommentThreadPayload } from "./web-overlay";
import { getStrings } from "./i18n";

export interface MobileCommentBridge {
  loadComments(mainAgentId: string): Promise<CommentView[]>;
  getThread(commentId: string): Promise<CommentThreadPayload>;
  createComment(mainAgentId: string, anchor: CommentAnchor, comment: string): Promise<CommentView>;
  replyComment(commentId: string, text: string, mergeAfterReply?: boolean): Promise<void>;
  mergeComment(commentId: string): Promise<void>;
  forkComment(commentId: string): Promise<{ agentId: string; workspaceId: string; created: boolean }>;
  openAgent(agentId: string, workspaceId: string): Promise<boolean>;
  deleteComment(commentId: string): Promise<void>;
  cancelComment(commentId: string): Promise<boolean>;
  subscribeChanges(listener: (mainAgentId: string) => void): () => void;
}

type SheetMode =
  | { kind: "list" }
  | { kind: "thread"; commentId: string }
  | { kind: "create" };

export function createMobileCommentsSheet(bridge: MobileCommentBridge) {
  return function MobileCommentsSheet(props: PluginButtonContentProps) {
    const t = getStrings();
    const agentId = props.context === "agent" ? props.agentId : "";
    const workspaceId = props.workspaceId;
    const colors = props.theme.colors;
    const fg = colors.foreground ?? "#f4f4f5";
    const muted = colors.foregroundMuted ?? "#a1a1aa";
    const border = colors.border ?? "rgba(128,128,128,0.22)";
    const surface = colors.surface1 ?? "rgba(128,128,128,0.08)";
    const amber = "#f59e0b";
    const blue = "#3b82f6";
    const red = "#ef4444";

    const [mode, setMode] = useState<SheetMode>({ kind: "list" });
    const [comments, setComments] = useState<CommentView[]>([]);
    const [loadingList, setLoadingList] = useState(true);
    const [thread, setThread] = useState<CommentThreadPayload | null>(null);
    const [loadingThread, setLoadingThread] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const threadEpoch = useRef(0);
    const sending = useRef(false);
    const stopInFlight = useRef(false);
    const [stopping, setStopping] = useState<string | null>(null);
    const [startingMerge, setStartingMerge] = useState<string | null>(null);
    const [replyDraft, setReplyDraft] = useState("");
    const [sendingReply, setSendingReply] = useState(false);

    const [quoteDraft, setQuoteDraft] = useState("");
    const [commentDraft, setCommentDraft] = useState("");
    const [creating, setCreating] = useState(false);

    const refreshList = useCallback(async () => {
      if (!agentId) return;
      try {
        const list = await bridge.loadComments(agentId);
        setComments(list);
      } catch (err) {
        setError(err instanceof Error ? err.message : t.loadingFailed);
      } finally {
        setLoadingList(false);
      }
    }, [agentId, t.loadingFailed]);

    const refreshThread = useCallback(
      async (commentId: string, silent = false) => {
        const epoch = threadEpoch.current;
        if (!silent) setLoadingThread(true);
        try {
          const payload = await bridge.getThread(commentId);
          if (threadEpoch.current !== epoch) return;
          setThread(payload);
          if (!silent) setError(null);
        } catch (err) {
          setError(err instanceof Error ? err.message : t.loadingFailed);
        } finally {
          if (!silent) setLoadingThread(false);
        }
      },
      [t.loadingFailed],
    );

    useEffect(() => {
      void refreshList();
      return bridge.subscribeChanges((changedAgentId) => {
        if (changedAgentId === agentId) {
          void refreshList();
        }
      });
    }, [agentId, refreshList]);

    useEffect(() => {
      if (mode.kind !== "thread") {
        setThread(null);
        return;
      }
      const cid = mode.commentId;
      void refreshThread(cid, false);
      const timer = setInterval(() => {
        void refreshThread(cid, true);
      }, 1500);
      return () => { clearInterval(timer); threadEpoch.current++; };
    }, [mode, refreshThread]);

    const handleCreate = async () => {
      const body = commentDraft.trim();
      if (!body || creating || !agentId) return;
      setCreating(true);
      setError(null);
      try {
        const selectedText = quoteDraft.trim() || body.slice(0, 80);
        const anchor: CommentAnchor = {
          selectedText,
          prefix: "",
          suffix: "",
          messageRole: "assistant",
          messageSnippet: selectedText,
        };
        const created = await bridge.createComment(agentId, anchor, body);
        setComments((prev) => [...prev, created]);
        setQuoteDraft("");
        setCommentDraft("");
        setMode({ kind: "thread", commentId: created.id });
      } catch (err) {
        setError(err instanceof Error ? err.message : t.commentFailed);
      } finally {
        setCreating(false);
      }
    };

    const handleReply = async (mergeAfterReply = false) => {
      if (mode.kind !== "thread") return;
      const text = replyDraft.trim();
      if (!text || sending.current || stopInFlight.current) return;
      sending.current = true;
      threadEpoch.current++;
      const previous = thread;
      setThread((prev) => prev?.comment.id === mode.commentId ? {
        ...prev, running: true, merge: mergeAfterReply ? { status: "waitingForReply" } : prev.merge,
      } : prev);
      setSendingReply(true);
      setReplyDraft("");
      setError(null);
      try {
        await bridge.replyComment(mode.commentId, text, mergeAfterReply);
        await refreshThread(mode.commentId, true);
      } catch (err) {
        setThread((prev) => prev?.comment.id === mode.commentId ? previous : prev);
        setReplyDraft((draft) => draft || text);
        setError(err instanceof Error ? err.message : t.sendFailed);
      } finally {
        sending.current = false;
        setSendingReply(false);
      }
    };

    const handleStop = async (commentId: string) => {
      if (stopInFlight.current) return;
      stopInFlight.current = true;
      setStopping(commentId);
      setError(null);
      try {
        const running = await bridge.cancelComment(commentId);
        threadEpoch.current++;
        setThread((prev) => prev?.comment.id === commentId ? { ...prev, running } : prev);
        void refreshThread(commentId, true);
      } catch (err) {
        setError(err instanceof Error ? err.message : t.stopFailed);
      } finally {
        stopInFlight.current = false;
        setStopping(null);
      }
    };

    const handleFork = async (comment: CommentView) => {
      if (comment.forkedAgentId) {
        await bridge.openAgent(comment.forkedAgentId, comment.workspaceId || workspaceId);
        props.close();
        return;
      }
      try {
        const res = await bridge.forkComment(comment.id);
        setComments((prev) =>
          prev.map((c) => (c.id === comment.id ? { ...c, forkedAgentId: res.agentId } : c)),
        );
        setThread((prev) =>
          prev && prev.comment.id === comment.id
            ? { ...prev, running: false, comment: { ...prev.comment, forkedAgentId: res.agentId } }
            : prev,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : t.sendFailed);
      }
    };

    const handleDelete = async (commentId: string) => {
      try {
        await bridge.deleteComment(commentId);
        setComments((prev) => prev.filter((c) => c.id !== commentId));
        setMode({ kind: "list" });
      } catch (err) {
        setError(err instanceof Error ? err.message : t.sendFailed);
      }
    };

    if (mode.kind === "create") {
      return (
        <View style={{ padding: 16, gap: 12, maxHeight: 520 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Pressable onPress={() => setMode({ kind: "list" })}>
              <Text style={{ color: muted, fontSize: 14, fontWeight: "600" }}>{t.mobileBackBtn}</Text>
            </Pressable>
            <Text style={{ color: fg, fontSize: 15, fontWeight: "600" }}>{t.mobileHeader}</Text>
            <View style={{ width: 48 }} />
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ color: muted, fontSize: 12, fontWeight: "600" }}>{t.mobileQuoteLabel}</Text>
            <TextInput
              value={quoteDraft}
              onChangeText={setQuoteDraft}
              placeholder={t.mobileQuotePlaceholder}
              placeholderTextColor={muted}
              multiline
              style={{
                borderWidth: 1,
                borderColor: border,
                borderRadius: 8,
                padding: 10,
                color: fg,
                backgroundColor: surface,
                minHeight: 44,
                maxHeight: 90,
                fontSize: 13,
              }}
            />
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ color: muted, fontSize: 12, fontWeight: "600" }}>{t.mobileCommentLabel}</Text>
            <TextInput
              value={commentDraft}
              onChangeText={setCommentDraft}
              placeholder={t.mobileCommentPlaceholder}
              placeholderTextColor={muted}
              multiline
              style={{
                borderWidth: 1,
                borderColor: border,
                borderRadius: 8,
                padding: 10,
                color: fg,
                backgroundColor: surface,
                minHeight: 72,
                maxHeight: 140,
                fontSize: 14,
              }}
            />
          </View>

          {error ? <Text style={{ color: red, fontSize: 12 }}>{error}</Text> : null}

          <Pressable
            onPress={() => void handleCreate()}
            disabled={creating || !commentDraft.trim()}
            style={{
              backgroundColor: amber,
              opacity: creating || !commentDraft.trim() ? 0.5 : 1,
              paddingVertical: 10,
              borderRadius: 8,
              alignItems: "center",
            }}
          >
            <Text style={{ color: "#111827", fontWeight: "700", fontSize: 14 }}>
              {creating ? t.submittingBtn : t.submitCommentBtn}
            </Text>
          </Pressable>
        </View>
      );
    }

    if (mode.kind === "thread") {
      const activeThread = thread?.comment.id === mode.commentId ? thread : null;
      const activeComment = activeThread?.comment ?? comments.find((c) => c.id === mode.commentId);
      const merge = activeThread?.merge;
      const merging = startingMerge === mode.commentId || merge?.status === "merging" || merge?.status === "waitingForReply";
      const isStopping = stopping === mode.commentId;
      const isForked = Boolean(activeComment?.forkedAgentId);
      const isRunning = Boolean(activeThread?.running && !isForked);

      return (
        <View style={{ padding: 14, gap: 10, maxHeight: 580 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Pressable onPress={() => setMode({ kind: "list" })}>
              <Text style={{ color: muted, fontSize: 14, fontWeight: "600" }}>{t.mobileBackBtn}</Text>
            </Pressable>
            <View style={{ flexDirection: "row", gap: 12 }}>
              <Pressable
                accessibilityLabel={t.mergeTooltip}
                disabled={merging}
                onPress={async () => {
                  setStartingMerge(mode.commentId);
                  try {
                    await bridge.mergeComment(mode.commentId);
                    await refreshThread(mode.commentId, true);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : t.sendFailed);
                  } finally {
                    setStartingMerge(null);
                  }
                }}
              >
                <Text style={{ color: merging ? muted : blue, fontSize: 13, fontWeight: "600" }}>
                  {merging ? t.merging : t.mergeBtn}
                </Text>
              </Pressable>
              {activeComment ? (
                <Pressable onPress={() => void handleFork(activeComment)}>
                  <Text style={{ color: blue, fontSize: 13, fontWeight: "600" }}>
                    {isForked ? t.forkedJumpBtn : t.mobileForkBtn}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable onPress={() => void handleDelete(mode.commentId)}>
                <Text style={{ color: red, fontSize: 13, fontWeight: "600" }}>{t.mobileDeleteBtn}</Text>
              </Pressable>
            </View>
          </View>

          {activeComment ? (
            <View
              style={{
                borderLeftWidth: 3,
                borderLeftColor: amber,
                paddingLeft: 10,
                paddingVertical: 4,
              }}
            >
              <Text style={{ color: muted, fontSize: 12 }} numberOfLines={2}>
                “{activeComment.anchor.selectedText}”
              </Text>
            </View>
          ) : null}

          {merge?.status === "waitingForReply" ? (
            <Text style={{ color: muted, fontSize: 12 }}>{t.waitToMerge}</Text>
          ) : null}
          {merge?.status === "sent" || merge?.status === "failed" ? (
            <Text style={{ color: merge.status === "failed" ? red : muted, fontSize: 12 }}>
              {merge.status === "failed" ? merge.error : t.mergeSent}
            </Text>
          ) : null}
          {error ? <Text style={{ color: red, fontSize: 12 }}>{error}</Text> : null}

          {isForked && activeComment?.forkedAgentId ? (
            <View style={{ paddingVertical: 20, alignItems: "center", gap: 12 }}>
              <Text style={{ color: muted, fontSize: 13, textAlign: "center" }}>
                {t.forkedNotice}
              </Text>
              <Pressable
                onPress={() => void handleFork(activeComment)}
                style={{
                  backgroundColor: "rgba(59, 130, 246, 0.16)",
                  borderWidth: 1,
                  borderColor: "rgba(59, 130, 246, 0.4)",
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                }}
              >
                <Text style={{ color: blue, fontWeight: "600", fontSize: 13 }}>
                  {t.forkedJumpBtn}
                </Text>
              </Pressable>
            </View>
          ) : (
            <>
              <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ gap: 12, paddingVertical: 4 }}>
                {loadingThread && !activeThread ? (
                  <ActivityIndicator size="small" color={amber} />
                ) : null}
                {(activeThread?.messages ?? []).map((msg) => {
                  const isAuthor = msg.role === "assistant";
                  const isErr = msg.role === "error";
                  return (
                    <View
                      key={msg.key}
                      style={{
                        paddingLeft: isAuthor ? 10 : 0,
                        borderLeftWidth: isAuthor ? 2 : 0,
                        borderLeftColor: "rgba(245, 158, 11, 0.5)",
                        gap: 3,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: "600",
                          color: isErr ? red : isAuthor ? amber : muted,
                        }}
                      >
                        {isErr ? t.badgeError : isAuthor ? t.badgeAuthor : t.badgeMe}
                      </Text>
                      {isAuthor ? (
                        <Markdown>{msg.text}</Markdown>
                      ) : (
                        <Text style={{ color: isErr ? red : fg, fontSize: 13.5, lineHeight: 20 }}>
                          {msg.text}
                        </Text>
                      )}
                    </View>
                  );
                })}
                {isRunning ? (
                  <Text style={{ color: amber, fontSize: 12, paddingLeft: 10 }}>
                    {t.authorReplying}
                  </Text>
                ) : null}
              </ScrollView>

              <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
                <TextInput
                  value={replyDraft}
                  onChangeText={setReplyDraft}
                  placeholder={t.followUpPlaceholder}
                  placeholderTextColor={muted}
                  multiline
                  style={{
                    flex: 1,
                    borderWidth: 1,
                    borderColor: border,
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    color: fg,
                    backgroundColor: surface,
                    minHeight: 38,
                    maxHeight: 96,
                    fontSize: 13.5,
                  }}
                />
                <Pressable
                  disabled={isStopping}
                  onPress={() => {
                    if (isRunning) {
                      void handleStop(mode.commentId);
                    } else {
                      void handleReply();
                    }
                  }}
                  style={{
                    backgroundColor: isRunning ? surface : amber,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    borderRadius: 8,
                  }}
                >
                  <Text style={{ color: isRunning ? fg : "#111827", fontWeight: "700", fontSize: 13 }}>
                    {isStopping ? t.stopping : isRunning ? t.stopBtn : sendingReply ? t.sendingBtn : t.sendBtn}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityHint={t.waitToMerge}
                  disabled={!replyDraft.trim() || sendingReply || isStopping || merging}
                  onPress={() => void handleReply(true)}
                  style={{ paddingHorizontal: 8, paddingVertical: 9 }}
                >
                  <Text style={{ color: !replyDraft.trim() || sendingReply || isStopping || merging ? muted : blue, fontSize: 13, fontWeight: "600" }}>
                    {t.replyAndMerge}
                  </Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
      );
    }

    // List view
    return (
      <View style={{ padding: 14, gap: 10, maxHeight: 540 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ color: fg, fontSize: 15, fontWeight: "700" }}>{t.mobileHeader}</Text>
          <Pressable
            onPress={() => {
              setError(null);
              setMode({ kind: "create" });
            }}
            style={{
              backgroundColor: "rgba(245, 158, 11, 0.16)",
              borderWidth: 1,
              borderColor: "rgba(245, 158, 11, 0.4)",
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 8,
            }}
          >
            <Text style={{ color: amber, fontSize: 12.5, fontWeight: "700" }}>{t.mobileNewBtn}</Text>
          </Pressable>
        </View>

        {loadingList ? (
          <View style={{ paddingVertical: 24, alignItems: "center" }}>
            <ActivityIndicator size="small" color={amber} />
          </View>
        ) : comments.length === 0 ? (
          <Text style={{ color: muted, fontSize: 13, lineHeight: 20, paddingVertical: 16 }}>
            {t.mobileEmpty}
          </Text>
        ) : (
          <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: 8 }}>
            {comments.map((c) => {
              const statusText = c.forkedAgentId
                ? t.previewForked
                : c.runtimeStatus === "running"
                  ? t.previewReplying
                  : c.replyCount > 0
                    ? ` · ${t.mobileReplyCount(c.replyCount)}`
                    : "";
              return (
                <Pressable
                  key={c.id}
                  onPress={() => {
                    setError(null);
                    setMode({ kind: "thread", commentId: c.id });
                  }}
                  style={{
                    borderWidth: 1,
                    borderColor: border,
                    borderRadius: 10,
                    padding: 10,
                    backgroundColor: surface,
                    gap: 4,
                  }}
                >
                  <View style={{ borderLeftWidth: 2.5, borderLeftColor: amber, paddingLeft: 8 }}>
                    <Text style={{ color: muted, fontSize: 12 }} numberOfLines={1}>
                      “{c.anchor.selectedText}”
                    </Text>
                  </View>
                  <Text style={{ color: fg, fontSize: 13.5, fontWeight: "500" }} numberOfLines={2}>
                    {c.initialComment}
                  </Text>
                  {statusText ? (
                    <Text style={{ color: c.forkedAgentId ? blue : amber, fontSize: 11.5 }}>
                      {statusText.replace(/^\s*·\s*/, "")}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        )}
      </View>
    );
  };
}
