export type Locale = "en" | "zh";

export function detectLocale(): Locale {
  try {
    const nav = (globalThis as { navigator?: { language?: string; languages?: readonly string[] } }).navigator;
    const raw =
      nav?.language ||
      nav?.languages?.[0] ||
      (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().locale : "") ||
      "en";
    return /^zh\b/i.test(raw) ? "zh" : "en";
  } catch {
    return "en";
  }
}

export interface Strings {
  pluginTitle: string;
  composerTooltip: string;
  commandOpen: string;
  selectionTooltip: string;
  emptyGuide: string;
  loadingFailed: string;
  sendFailed: string;
  commentFailed: string;
  mergeBtn: string;
  mergeTooltip: string;
  merging: string;
  mergeSent: string;
  forkTooltipJump: string;
  forkTooltipCreate: string;
  forkedToast: string;
  forkedNotice: string;
  forkedJumpBtn: string;
  deleteTooltip: string;
  closeTooltip: string;
  prevTooltip: string;
  nextTooltip: string;
  resizeTooltip: string;
  badgeMe: string;
  badgeAuthor: string;
  badgeError: string;
  authorReplying: string;
  followUpPlaceholder: string;
  newCommentPlaceholder: string;
  sendBtn: string;
  stopBtn: string;
  stopping: string;
  stopFailed: string;
  replyAndMerge: string;
  waitToMerge: string;
  sendingBtn: string;
  submitCommentBtn: string;
  submittingBtn: string;
  cancelBtn: string;
  previewForked: string;
  previewReplying: string;
  previewViewFork: string;
  previewExpand: string;
  // Mobile bottom sheet
  mobileHeader: string;
  mobileNewBtn: string;
  mobileBackBtn: string;
  mobileEmpty: string;
  mobileQuoteLabel: string;
  mobileQuotePlaceholder: string;
  mobileCommentLabel: string;
  mobileCommentPlaceholder: string;
  mobileReplyCount: (n: number) => string;
  mobileForkBtn: string;
  mobileDeleteBtn: string;
}

const EN: Strings = {
  pluginTitle: "Inline Comments",
  composerTooltip: "Inline Comments",
  commandOpen: "Inline Comments: Toggle Margin Cards",
  selectionTooltip: "Comment (C)",
  emptyGuide: "Select any sentence in the chat and click the comment icon (or press C) to start an inline thread.",
  loadingFailed: "Failed to load comment",
  sendFailed: "Failed to send",
  commentFailed: "Failed to create comment",
  mergeBtn: "Merge",
  mergeTooltip: "Summarize your feedback and send it to the main session",
  merging: "Merging…",
  mergeSent: "Last feedback summary sent to the main session",
  forkTooltipJump: "Open forked session",
  forkTooltipCreate: "Fork into sidebar session",
  forkedToast: "Forked into sidebar. Open it from the session list.",
  forkedNotice: "This comment was forked into a sidebar session.",
  forkedJumpBtn: "Open Forked Session →",
  deleteTooltip: "Delete comment",
  closeTooltip: "Close card",
  prevTooltip: "Previous comment",
  nextTooltip: "Next comment",
  resizeTooltip: "Drag to resize width · Double-click to reset",
  badgeMe: "Me",
  badgeAuthor: "Author",
  badgeError: "Error",
  authorReplying: "Author is replying…",
  followUpPlaceholder: "Ask a follow-up… (Enter to send)",
  newCommentPlaceholder: "Write a comment or question… (Enter to send, Shift+Enter for newline)",
  sendBtn: "Send",
  stopBtn: "Stop",
  stopping: "Stopping…",
  stopFailed: "Could not stop the reply",
  replyAndMerge: "Reply & merge",
  waitToMerge: "Will merge into the main session when the reply finishes",
  sendingBtn: "…",
  submitCommentBtn: "Comment",
  submittingBtn: "Sending…",
  cancelBtn: "Cancel",
  previewForked: " · Forked",
  previewReplying: " · Replying…",
  previewViewFork: "View Fork →",
  previewExpand: "Open →",
  mobileHeader: "Inline Comments",
  mobileNewBtn: "+ New",
  mobileBackBtn: "← Back",
  mobileEmpty: "No comments on this chat yet. Tap + New to start a side thread with prior context.",
  mobileQuoteLabel: "Quoted sentence (optional)",
  mobileQuotePlaceholder: "Paste or type the sentence you want to comment on…",
  mobileCommentLabel: "Comment",
  mobileCommentPlaceholder: "Ask a question or leave a note…",
  mobileReplyCount: (n) => (n === 1 ? "1 reply" : `${n} replies`),
  mobileForkBtn: "Fork",
  mobileDeleteBtn: "Delete",
};

const ZH: Strings = {
  pluginTitle: "划词评论",
  composerTooltip: "划词评论",
  commandOpen: "划词评论：展开侧边栏",
  selectionTooltip: "评论 (C)",
  emptyGuide: "在左侧对话中选中任意一句话，点击评论图标（或按 C 键）即可发起评论。",
  loadingFailed: "加载评论失败",
  sendFailed: "发送失败",
  commentFailed: "评论发送失败",
  mergeBtn: "合并",
  mergeTooltip: "合并回主会话：总结并发送这条评论里的用户反馈",
  merging: "正在合并…",
  mergeSent: "上次反馈摘要已发回主会话",
  forkTooltipJump: "跳转到已创建的 Fork 会话",
  forkTooltipCreate: "展开为独立 Fork 会话（显示在左侧边栏）",
  forkedToast: "已在左侧边栏展开，请从左侧会话列表打开",
  forkedNotice: "该评论已 Fork 为独立会话，不在此处显示。",
  forkedJumpBtn: "⑂ 跳转到 Fork 会话 →",
  deleteTooltip: "删除评论",
  closeTooltip: "关闭卡片",
  prevTooltip: "上一条评论",
  nextTooltip: "下一条评论",
  resizeTooltip: "拖动调整宽度 · 双击恢复默认",
  badgeMe: "我",
  badgeAuthor: "作者",
  badgeError: "出错",
  authorReplying: "作者回复中…",
  followUpPlaceholder: "继续追问… (Enter 发送)",
  newCommentPlaceholder: "写下你的评论或追问（Enter 发送，Shift+Enter 换行）…",
  sendBtn: "发送",
  stopBtn: "停止",
  stopping: "正在停止…",
  stopFailed: "停止回复失败",
  replyAndMerge: "回复并合并",
  waitToMerge: "本轮回复完成后将合并到主会话",
  sendingBtn: "…",
  submitCommentBtn: "发送评论",
  submittingBtn: "发送中…",
  cancelBtn: "取消",
  previewForked: " · 已 Fork",
  previewReplying: " · 作者回复中…",
  previewViewFork: "查看 Fork →",
  previewExpand: "展开评论 →",
  mobileHeader: "划词评论",
  mobileNewBtn: "+ 新评论",
  mobileBackBtn: "← 返回",
  mobileEmpty: "当前对话还没有评论。点右上角「+ 新评论」即可带前文发起独立讨论。",
  mobileQuoteLabel: "引用句子（可选）",
  mobileQuotePlaceholder: "粘贴或输入你想评论的那句话…",
  mobileCommentLabel: "评论内容",
  mobileCommentPlaceholder: "写下你的问题或批注…",
  mobileReplyCount: (n) => `${n} 条回复`,
  mobileForkBtn: "Fork",
  mobileDeleteBtn: "删除",
};

export function getStrings(): Strings {
  return detectLocale() === "zh" ? ZH : EN;
}
