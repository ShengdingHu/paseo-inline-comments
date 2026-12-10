import { Platform } from "react-native";
import type {
  CommentAnchor,
  CommentMessage,
  CommentView,
  MergeState,
  RenderedMath,
} from "../shared/contracts";
import { renderRichMarkdown } from "./rich-render";
import { getStrings } from "./i18n";

/**
 * Pure-DOM Feishu-style inline comments overlay for Paseo Web / Desktop.
 *
 * - Never opens a separate Paseo page/tab. Everything stays right on top of the current chat:
 *   1. Select any sentence in a chat message -> compact "💬 评论 C" bar pops up.
 *   2. Click or press C -> inline comment box appears beside the selection.
 *   3. Submit -> spawns an independent background author session with prior context,
 *      draws a subtle amber underline beneath the sentence, and slides out a clean
 *      Feishu-style right-hand comment drawer on top of the chat (never navigates away).
 *   4. Close drawer -> only the subtle underline remains under the sentence.
 *   5. Hover the underlined sentence -> compact preview bar with "展开评论 →" button;
 *      clicking it (or clicking the underline) opens the right-hand comment drawer to that thread.
 *   6. Inside the drawer -> model's author reply streams live beneath your comment, and you can
 *      keep asking follow-ups right there without touching or interrupting the main session.
 */

// Minimal DOM typings (plugin tsconfig intentionally omits the full DOM lib).
interface DomRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface DomNode {
  readonly nodeType: number;
  readonly nodeValue: string | null;
  readonly parentElement: DomElement | null;
  readonly childNodes: ArrayLike<DomNode>;
  readonly textContent: string | null;
}

interface DomElement extends DomNode {
  readonly tagName: string;
  readonly style: Record<string, string>;
  readonly offsetWidth: number;
  readonly offsetHeight: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  scrollTop: number;
  innerHTML: string;
  textContent: string | null;
  closest(selector: string): DomElement | null;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement>;
  getBoundingClientRect(): DomRect;
  getClientRects(): ArrayLike<DomRect>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  contains(node: unknown): boolean;
  appendChild(child: DomElement): void;
  remove(): void;
  scrollIntoView(options?: { behavior?: string; block?: string }): void;
  addEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
}

interface DomTextArea extends DomElement {
  value: string;
  placeholder: string;
  rows: number;
  disabled: boolean;
  focus(): void;
  select(): void;
}

interface DomRange {
  setStart(node: DomNode, offset: number): void;
  setEnd(node: DomNode, offset: number): void;
  getBoundingClientRect(): DomRect;
  getClientRects(): ArrayLike<DomRect>;
  cloneRange(): DomRange;
}

interface DomSelection {
  readonly isCollapsed: boolean;
  readonly rangeCount: number;
  readonly anchorNode: DomNode | null;
  readonly focusNode: DomNode | null;
  getRangeAt(index: number): DomRange;
  toString(): string;
  removeAllRanges(): void;
}

interface DomEvent {
  readonly target: unknown;
  readonly button?: number;
  readonly buttons?: number;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly key?: string;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

interface DomMutationObserver {
  observe(target: DomNode, options: { childList?: boolean; subtree?: boolean; characterData?: boolean }): void;
  disconnect(): void;
}

interface DomDocument {
  readonly body: DomElement;
  readonly activeElement: unknown;
  createElement(tag: string): DomElement;
  createRange(): DomRange;
  getSelection(): DomSelection | null;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement>;
  addEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
}

interface DomWindow {
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly location?: { readonly href?: string; readonly pathname?: string };
  getComputedStyle?(el: DomElement): {
    readonly position: string;
    readonly zIndex: string;
    readonly color?: string;
    readonly backgroundColor?: string;
    getPropertyValue?(name: string): string;
  };
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(handle: number): void;
  addEventListener(type: string, listener: () => void, capture?: boolean): void;
  removeEventListener(type: string, listener: () => void, capture?: boolean): void;
}

declare const document: DomDocument;
declare const window: DomWindow;
declare const MutationObserver: new (callback: () => void) => DomMutationObserver;

const MESSAGE_SELECTOR = '[data-testid="assistant-message"], [data-testid="user-message"]';
const AGENT_TAB_SELECTOR = '[data-testid^="workspace-tab-agent_"][aria-selected="true"]';
const AGENT_TAB_PREFIX = "workspace-tab-agent_";
const COMPOSER_SELECTOR = "[data-composer-input]";
const UI_ROOT_ATTR = "data-paseo-inline-comments-ui";
const EXCLUDED_SELECTION_SELECTOR =
  `[${UI_ROOT_ATTR}], [data-composer-input], [role="tablist"], [role="navigation"], [role="dialog"], nav, aside, textarea, input, select, button`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const GAP = 8;

export interface CommentThreadPayload {
  comment: CommentView;
  messages: CommentMessage[];
  running: boolean;
  merge: MergeState;
  mathAssets: Record<string, RenderedMath>;
}

export interface WebCommentBridge {
  loadComments(mainAgentId: string): Promise<CommentView[]>;
  getThread(commentId: string, mathColor?: string): Promise<CommentThreadPayload>;
  createComment(mainAgentId: string, anchor: CommentAnchor, comment: string): Promise<CommentView>;
  replyComment(commentId: string, text: string, mergeAfterReply?: boolean): Promise<void>;
  mergeComment(commentId: string): Promise<void>;
  forkComment(commentId: string): Promise<{ agentId: string; workspaceId: string; created: boolean }>;
  openAgent(agentId: string, workspaceId: string): Promise<boolean>;
  setResolved(commentId: string, resolved: boolean): Promise<CommentView>;
  deleteComment(commentId: string): Promise<void>;
  cancelComment(commentId: string): Promise<boolean>;
  subscribeChanges(listener: (mainAgentId: string) => void): () => void;
  resolveFallbackAgentId(): string | null;
  isKnownAgentId(agentId: string): boolean;
}

export interface InlineCommentOverlayController {
  openDrawer(mainAgentId?: string, commentId?: string): void;
  closeDrawer(): void;
  dispose(): void;
}

interface PickedSelection {
  readonly text: string;
  readonly agentId: string;
  readonly message: DomElement;
  readonly range: DomRange;
  readonly anchor: CommentAnchor;
}

interface TextSegment {
  node: DomNode;
  start: number;
  end: number;
}

interface RenderedAnchor {
  comment: CommentView;
  message: DomElement;
  rects: DomRect[];
  bounds: DomRect;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function isVisible(el: DomElement): boolean {
  const rects = el.getClientRects();
  if (!rects || rects.length === 0) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function isEditable(element: unknown): boolean {
  const target = element as DomElement | null;
  if (!target?.tagName) return false;
  return (
    /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) ||
    target.closest('[contenteditable=""], [contenteditable="true"]') !== null
  );
}

function isInsidePluginUi(target: unknown): boolean {
  const el = target as DomElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return el.closest(`[${UI_ROOT_ATTR}]`) !== null;
}

function hasVisibleComposerInSubtree(root: DomElement): boolean {
  const composers = root.querySelectorAll(COMPOSER_SELECTOR);
  for (let i = 0; i < composers.length; i += 1) {
    if (isVisible(composers[i])) return true;
  }
  return false;
}

function messageOf(node: DomNode | null): DomElement | null {
  if (!node) return null;
  const el = node.nodeType === 1 ? (node as unknown as DomElement) : node.parentElement;
  if (!el) return null;
  if (el.closest(EXCLUDED_SELECTION_SELECTOR)) return null;

  const direct = el.closest(MESSAGE_SELECTOR);
  if (direct) return direct;

  let candidate: DomElement = el;
  let cur: DomElement | null = el;
  while (cur && cur !== document.body) {
    if (hasVisibleComposerInSubtree(cur)) {
      return candidate;
    }
    const r = cur.getBoundingClientRect();
    if (r.width >= 180 && r.height >= 16 && r.height < window.innerHeight * 0.85) {
      candidate = cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function agentIdFromUrl(bridge: WebCommentBridge): string | null {
  const href = window.location?.href ?? "";
  const matches = href.match(UUID_RE);
  if (!matches) return null;
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    if (bridge.isKnownAgentId(matches[i])) return matches[i];
  }
  return matches[matches.length - 1] ?? null;
}

function agentIdOf(element: DomElement, bridge: WebCommentBridge): string | null {
  for (let scope = element.parentElement; scope; scope = scope.parentElement) {
    const tab = scope.querySelector(AGENT_TAB_SELECTOR);
    if (tab && isVisible(tab)) {
      const id = tab.getAttribute("data-testid")?.slice(AGENT_TAB_PREFIX.length);
      if (id) return id;
    }
  }
  const activeTabs = document.querySelectorAll(AGENT_TAB_SELECTOR);
  for (let i = 0; i < activeTabs.length; i += 1) {
    const tab = activeTabs[i];
    if (!isVisible(tab)) continue;
    const id = tab.getAttribute("data-testid")?.slice(AGENT_TAB_PREFIX.length);
    if (id) return id;
  }
  return agentIdFromUrl(bridge) ?? bridge.resolveFallbackAgentId();
}

function activeMainAgentIdsOnScreen(bridge: WebCommentBridge): string[] {
  const ids = new Set<string>();
  const tabs = document.querySelectorAll(AGENT_TAB_SELECTOR);
  for (let i = 0; i < tabs.length; i += 1) {
    const tab = tabs[i];
    if (!isVisible(tab)) continue;
    const id = tab.getAttribute("data-testid")?.slice(AGENT_TAB_PREFIX.length);
    if (id) ids.add(id);
  }
  if (ids.size === 0) {
    const fallback = agentIdFromUrl(bridge) ?? bridge.resolveFallbackAgentId();
    if (fallback) ids.add(fallback);
  }
  return [...ids];
}

function findChatPaneRect(
  agentId: string | null,
  commentId: string | null,
  anchors: RenderedAnchor[],
  bridge: WebCommentBridge,
): DomRect | null {
  // 1. Prefer the exact chat pane containing the active comment's anchor element
  if (commentId) {
    const hit = anchors.find((item) => item.comment.id === commentId);
    if (hit) {
      let cur: DomElement | null = hit.message;
      while (cur && cur !== document.body) {
        if (hasVisibleComposerInSubtree(cur)) {
          const r = cur.getBoundingClientRect();
          if (r.width >= 260 && r.height >= 260) return r;
        }
        cur = cur.parentElement;
      }
    }
  }

  // 2. Otherwise match the visible chat pane owning `agentId`
  const panes = visibleChatPaneRoots();
  if (agentId) {
    for (const pane of panes) {
      if (agentIdOf(pane, bridge) === agentId) {
        return pane.getBoundingClientRect();
      }
    }
  }
  return panes[0]?.getBoundingClientRect() ?? null;
}

function visibleChatPaneRoots(): DomElement[] {
  const composers = document.querySelectorAll(COMPOSER_SELECTOR);
  const panes: DomElement[] = [];
  for (let i = 0; i < composers.length; i += 1) {
    const comp = composers[i];
    if (!isVisible(comp)) continue;
    const compRect = comp.getBoundingClientRect();
    let cur = comp.parentElement;
    let best: DomElement | null = null;
    while (cur && cur !== document.body) {
      const r = cur.getBoundingClientRect();
      // Stop climbing as soon as a container widens much beyond the chat column (e.g. split view wrapper)
      if (best && r.width > compRect.width + 160) break;
      if (r.height >= 300 && r.width >= 260) {
        best = cur;
      }
      cur = cur.parentElement;
    }
    if (best && !panes.includes(best)) panes.push(best);
  }
  return panes;
}

function collectTextSegments(root: DomElement): { fullText: string; segments: TextSegment[] } {
  const segments: TextSegment[] = [];
  let fullText = "";

  const walk = (node: DomNode) => {
    if (node.nodeType === 3) {
      const val = node.nodeValue ?? "";
      if (val.length > 0) {
        const start = fullText.length;
        fullText += val;
        segments.push({ node, start, end: fullText.length });
      }
      return;
    }
    if (node.nodeType === 1) {
      const el = node as DomElement;
      const tag = el.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") return;
      if (el.getAttribute(UI_ROOT_ATTR) !== null) return;
      if (el.getAttribute("data-composer-input") !== null) return;
      if (tag === "TEXTAREA" || tag === "INPUT") return;
      const children = el.childNodes;
      for (let i = 0; i < children.length; i += 1) {
        walk(children[i]);
      }
    }
  };

  walk(root);
  return { fullText, segments };
}

function normalizeWhitespaceWithMap(raw: string): { norm: string; toRaw: number[] } {
  let norm = "";
  const toRaw: number[] = [];
  let inSpace = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (/\s/.test(ch)) {
      if (norm.length > 0 && !inSpace) {
        norm += " ";
        toRaw.push(i);
        inSpace = true;
      }
    } else {
      norm += ch;
      toRaw.push(i);
      inSpace = false;
    }
  }
  while (norm.endsWith(" ")) {
    norm = norm.slice(0, -1);
    toRaw.pop();
  }
  return { norm, toRaw };
}

function buildRangeFromRawOffsets(
  segments: TextSegment[],
  rawStart: number,
  rawEnd: number,
): DomRange | null {
  let startNode: DomNode | null = null;
  let startOffset = 0;
  let endNode: DomNode | null = null;
  let endOffset = 0;

  for (const seg of segments) {
    if (!startNode && rawStart >= seg.start && rawStart < seg.end) {
      startNode = seg.node;
      startOffset = rawStart - seg.start;
    }
    if (rawEnd > seg.start && rawEnd <= seg.end) {
      endNode = seg.node;
      endOffset = rawEnd - seg.start;
      break;
    }
  }
  if (!startNode || !endNode) return null;
  try {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
  } catch {
    return null;
  }
}

function buildRangesFromRawOffsets(
  segments: TextSegment[],
  rawStart: number,
  rawEnd: number,
): DomRange[] {
  const fullRange = buildRangeFromRawOffsets(segments, rawStart, rawEnd);
  return fullRange ? [fullRange] : [];
}

/**
 * Find one or more DOM ranges matching an anchor.
 * Handles:
 *  1) Exact text match (with prefix/suffix disambiguation)
 *  2) Whitespace-normalized match
 *  3) Whitespace-stripped match (cross-block selections)
 *  4) Per-line / multi-segment matching (essential when React Native Web Markdown inserts
 *     non-selectable bullet/number markers like "•" or "1." between list items so
 *     selection.toString() omits markers that DOM text nodes contain!)
 */
function findAnchorRangesInMessage(
  message: DomElement,
  anchor: CommentAnchor,
): DomRange[] {
  const { fullText, segments } = collectTextSegments(message);
  if (!fullText) return [];

  const target = anchor.selectedText;
  const exactHits: number[] = [];
  let idx = fullText.indexOf(target);
  while (idx !== -1) {
    exactHits.push(idx);
    idx = fullText.indexOf(target, idx + 1);
  }
  if (exactHits.length > 0) {
    let bestIdx = exactHits[0];
    let bestScore = -1;
    for (const hit of exactHits) {
      let score = 0;
      if (anchor.prefix) {
        const before = fullText.slice(Math.max(0, hit - anchor.prefix.length - 8), hit);
        if (before.endsWith(anchor.prefix)) score += 3;
        else if (before.includes(anchor.prefix.slice(-16))) score += 1;
      }
      if (anchor.suffix) {
        const after = fullText.slice(hit + target.length, hit + target.length + anchor.suffix.length + 8);
        if (after.startsWith(anchor.suffix)) score += 3;
        else if (after.includes(anchor.suffix.slice(0, 16))) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = hit;
      }
    }
    return buildRangesFromRawOffsets(segments, bestIdx, bestIdx + target.length);
  }

  const { norm, toRaw } = normalizeWhitespaceWithMap(fullText);
  const normNeedle = anchor.selectedText.replace(/\s+/g, " ").trim();
  if (!normNeedle) return [];
  const normIdx = norm.indexOf(normNeedle);
  if (normIdx >= 0) {
    const rawStart = toRaw[normIdx];
    const lastNormIdx = normIdx + normNeedle.length - 1;
    const rawEnd = (toRaw[lastNormIdx] ?? rawStart) + 1;
    return buildRangesFromRawOffsets(segments, rawStart, rawEnd);
  }

  // Whitespace-stripped compact index (shared by strategies 3 & 4)
  let compact = "";
  const compactToRaw: number[] = [];
  for (let i = 0; i < fullText.length; i += 1) {
    if (!/\s/.test(fullText[i])) {
      compact += fullText[i];
      compactToRaw.push(i);
    }
  }
  const compactNeedle = anchor.selectedText.replace(/\s+/g, "");
  if (!compactNeedle) return [];

  const compactIdx = compact.indexOf(compactNeedle);
  if (compactIdx >= 0) {
    const rawStart = compactToRaw[compactIdx];
    const lastCompactIdx = compactIdx + compactNeedle.length - 1;
    const rawEnd = (compactToRaw[lastCompactIdx] ?? rawStart) + 1;
    return buildRangesFromRawOffsets(segments, rawStart, rawEnd);
  }

  // Strategy 4: Multi-line / cross-list-item matching.
  // Each selected line is matched sequentially in `compact` so intervening DOM list bullets
  // (•, ·, 1., 2.), inline math SVGs, or empty separators never break anchoring.
  const rawLines = anchor.selectedText
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[•·◦▪▸\-*]|\d+[.)、])\s*/, "").replace(/\s+/g, ""))
    .filter((line) => line.length >= 2);

  if (rawLines.length >= 2) {
    const lineRanges: DomRange[] = [];
    let cursor = 0;
    let firstRawStart = -1;
    let lastRawEnd = -1;
    for (const lineNeedle of rawLines) {
      let pos = compact.indexOf(lineNeedle, cursor);
      if (pos < 0 && lineNeedle.length > 24) {
        // Fallback to head slice of the line if inline math/markup split the middle
        pos = compact.indexOf(lineNeedle.slice(0, 20), cursor);
      }
      if (pos < 0) continue;
      const matchLen = compact.startsWith(lineNeedle, pos)
        ? lineNeedle.length
        : Math.min(lineNeedle.length, 20);
      const rStart = compactToRaw[pos];
      const rEnd = (compactToRaw[pos + matchLen - 1] ?? rStart) + 1;
      if (firstRawStart < 0) firstRawStart = rStart;
      lastRawEnd = rEnd;
      const r = buildRangeFromRawOffsets(segments, rStart, rEnd);
      if (r) lineRanges.push(r);
      cursor = pos + matchLen;
    }
    if (lineRanges.length > 0) {
      return lineRanges;
    }
    if (firstRawStart >= 0 && lastRawEnd > firstRawStart) {
      return buildRangesFromRawOffsets(segments, firstRawStart, lastRawEnd);
    }
  }

  // Strategy 5: Single-line selection spanning inline math/code gaps: anchor from head to tail
  if (compactNeedle.length >= 16) {
    const headLen = Math.min(18, Math.floor(compactNeedle.length / 2));
    const tailLen = Math.min(18, Math.floor(compactNeedle.length / 2));
    const headIdx = compact.indexOf(compactNeedle.slice(0, headLen));
    if (headIdx >= 0) {
      const tailSearchEnd = Math.min(compact.length, headIdx + compactNeedle.length + 120);
      const tailWindow = compact.slice(headIdx + headLen, tailSearchEnd);
      const tailRel = tailWindow.indexOf(compactNeedle.slice(-tailLen));
      const rawStart = compactToRaw[headIdx];
      const rawEnd =
        tailRel >= 0
          ? (compactToRaw[headIdx + headLen + tailRel + tailLen - 1] ?? rawStart) + 1
          : (compactToRaw[headIdx + headLen - 1] ?? rawStart) + 1;
      return buildRangesFromRawOffsets(segments, rawStart, rawEnd);
    }
  }

  return [];
}

function computeAnchorFromSelection(message: DomElement, selectedText: string): CommentAnchor {
  const { fullText } = collectTextSegments(message);
  const idx = fullText.indexOf(selectedText);
  const prefix = idx >= 0 ? fullText.slice(Math.max(0, idx - 40), idx) : "";
  const suffix = idx >= 0 ? fullText.slice(idx + selectedText.length, idx + selectedText.length + 40) : "";
  const messageFingerprint = fullText.replace(/\s+/g, " ").trim().slice(0, 180);
  return {
    selectedText: selectedText.slice(0, 2000),
    prefix: prefix.slice(-120),
    suffix: suffix.slice(0, 120),
    messageFingerprint,
  };
}

function readSelection(bridge: WebCommentBridge): PickedSelection | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const raw = selection.toString();
  const text = raw.trim();
  if (!text || text.length < 2) return null;
  const anchorMsg = messageOf(selection.anchorNode);
  const focusMsg = messageOf(selection.focusNode);
  if (!anchorMsg || !focusMsg) return null;
  const agentId = agentIdOf(anchorMsg, bridge);
  if (!agentId) return null;
  const range = selection.getRangeAt(0).cloneRange();
  return {
    text,
    agentId,
    message: anchorMsg,
    range,
    anchor: computeAnchorFromSelection(anchorMsg, text),
  };
}

function unionRects(rects: DomRect[]): DomRect {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function findScrollClipBounds(message: DomElement): DomRect {
  let cur = message.parentElement;
  while (cur && cur !== document.body) {
    const r = cur.getBoundingClientRect();
    if (r.height > 160 && r.height < window.innerHeight - 20 && r.width > 200) {
      return r;
    }
    cur = cur.parentElement;
  }
  return {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight,
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

function truncateText(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max)}…`;
}

function formatRelativeTime(ts: number): string {
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

let toastEl: DomElement | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function cssColorToHex(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(s)) return s;
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  if (!m) return null;
  const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
  return `#${hex(Number(m[1]))}${hex(Number(m[2]))}${hex(Number(m[3]))}`;
}

/** Read the active Paseo foreground text color in #rrggbb so MathJax formulas match light & dark themes. */
function resolveForegroundHex(sampleEl?: DomElement | null): string {
  try {
    const cs = window.getComputedStyle?.(sampleEl ?? document.body);
    const varHex = cssColorToHex(cs?.getPropertyValue?.("--colors-foreground"));
    if (varHex) return varHex;
    const fgHex = cssColorToHex(cs?.color);
    if (fgHex) return fgHex;
  } catch {
    // ignore
  }
  return "#f4f4f5";
}

function showToast(message: string): void {
  toastEl?.remove();
  if (toastTimer !== null) clearTimeout(toastTimer);
  const el = document.createElement("div");
  el.setAttribute(UI_ROOT_ATTR, "toast");
  el.textContent = message;
  Object.assign(el.style, {
    position: "fixed",
    zIndex: "2147483300",
    left: "50%",
    top: "52px",
    transform: "translateX(-50%)",
    padding: "7px 14px",
    borderRadius: "999px",
    border: "1px solid var(--colors-border-accent, rgba(245,158,11,0.45))",
    background: "var(--colors-popover, #1e1e22)",
    color: "var(--colors-foreground, #f4f4f5)",
    boxShadow: "0 8px 24px rgba(0,0,0,0.32)",
    font: "12.5px/1.4 system-ui, -apple-system, sans-serif",
    pointerEvents: "none",
  });
  document.body.appendChild(el);
  toastEl = el;
  toastTimer = setTimeout(() => {
    el.remove();
    if (toastEl === el) toastEl = null;
    toastTimer = null;
  }, 2400);
}

/* ------------------------------------------------------------------ */
/* Main Installer                                                      */
/* ------------------------------------------------------------------ */

export function installInlineCommentOverlay(
  bridge: WebCommentBridge,
): InlineCommentOverlayController {
  if (Platform.OS !== "web" || typeof document === "undefined") {
    return {
      openDrawer: () => {},
      closeDrawer: () => {},
      dispose: () => {},
    };
  }

  let disposed = false;

  // Cache of comments per mainAgentId
  const commentsByAgent = new Map<string, CommentView[]>();
  const inflightFetches = new Set<string>();

  // Overlay layer for underlines (never mutates React DOM)
  const overlayLayer = document.createElement("div");
  overlayLayer.setAttribute(UI_ROOT_ATTR, "overlay");
  Object.assign(overlayLayer.style, {
    position: "fixed",
    inset: "0",
    pointerEvents: "none",
    zIndex: "2147482000",
    overflow: "hidden",
  });
  document.body.appendChild(overlayLayer);

  // Floating UI handles
  let selectionBar: DomElement | null = null;
  let activeSelection: PickedSelection | null = null;
  let composerCard: DomElement | null = null;
  let hoverCard: DomElement | null = null;
  let hoveredCommentId: string | null = null;
  let hoverHideTimer: ReturnType<typeof setTimeout> | null = null;
  let flashCommentId: string | null = null;
  let flashTimer: ReturnType<typeof setTimeout> | null = null;
  let renderedAnchors: RenderedAnchor[] = [];
  let layoutFrame: number | null = null;

  // Floating Feishu-style multi-card margin stack state (never opens a separate page!)
  interface OpenCardState {
    commentId: string;
    el: DomElement;
    thread: CommentThreadPayload | null;
    loading: boolean;
    sending: boolean;
    startingMerge: boolean;
    stopping: boolean;
    threadEpoch: number;
    error: string | null;
    draftValue: string;
    lastRenderSig: string;
    pollTimer: ReturnType<typeof setInterval> | null;
  }

  let drawerMainAgentId: string | null = null;
  let focusedCardId: string | null = null;
  const openCards = new Map<string, OpenCardState>();
  const rememberedOpenCardsByAgent = new Map<string, string[]>();
  const fetchSeqByAgent = new Map<string, number>();
  let lastVisibleAgentsKey = "";
  let emptyDrawerEl: DomElement | null = null;

  const WIDTH_STORAGE_KEY = "paseo-inline-comments.cardWidth";
  const DEFAULT_CARD_WIDTH = 370;
  const MIN_CARD_WIDTH = 280;
  const loadSavedCardWidth = (): number => {
    try {
      const storage = (globalThis as { localStorage?: { getItem?(k: string): string | null } }).localStorage;
      const raw = storage?.getItem?.(WIDTH_STORAGE_KEY);
      const parsed = raw ? Number(raw) : NaN;
      if (Number.isFinite(parsed) && parsed >= MIN_CARD_WIDTH && parsed <= 1400) {
        return Math.round(parsed);
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_CARD_WIDTH;
  };
  const saveCardWidth = (w: number) => {
    try {
      const storage = (globalThis as { localStorage?: { setItem?(k: string, v: string): void } }).localStorage;
      storage?.setItem?.(WIDTH_STORAGE_KEY, String(Math.round(w)));
    } catch {
      // ignore storage errors
    }
  };
  let preferredCardWidth = loadSavedCardWidth();
  let activeResize: {
    edge: "left" | "right";
    startX: number;
    startWidth: number;
    prevUserSelect: string;
    prevCursor: string;
    handle: DomElement;
  } | null = null;

  const endActiveResize = () => {
    if (!activeResize) return;
    document.body.style.userSelect = activeResize.prevUserSelect;
    document.body.style.cursor = activeResize.prevCursor;
    activeResize.handle.style.background = "transparent";
    saveCardWidth(preferredCardWidth);
    activeResize = null;
  };

  const rememberOpenCard = (mainAgentId: string, commentId: string) => {
    const prev = rememberedOpenCardsByAgent.get(mainAgentId) ?? [];
    if (!prev.includes(commentId)) {
      rememberedOpenCardsByAgent.set(mainAgentId, [...prev.slice(-5), commentId]);
    }
  };

  const forgetOpenCard = (mainAgentId: string | null, commentId: string) => {
    if (!mainAgentId) return;
    const prev = rememberedOpenCardsByAgent.get(mainAgentId);
    if (!prev) return;
    const next = prev.filter((id) => id !== commentId);
    if (next.length === 0) rememberedOpenCardsByAgent.delete(mainAgentId);
    else rememberedOpenCardsByAgent.set(mainAgentId, next);
  };

  const clearHoverTimer = () => {
    if (hoverHideTimer !== null) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
  };

  const hideSelectionBar = () => {
    selectionBar?.remove();
    selectionBar = null;
    activeSelection = null;
  };

  const hideComposer = () => {
    composerCard?.remove();
    composerCard = null;
  };

  const hideHoverCard = () => {
    clearHoverTimer();
    hoverCard?.remove();
    hoverCard = null;
    hoveredCommentId = null;
  };

  const scheduleHideHoverCard = () => {
    clearHoverTimer();
    hoverHideTimer = setTimeout(() => {
      hideHoverCard();
    }, 220);
  };

  const stopCardPolling = (card: OpenCardState) => {
    if (card.pollTimer !== null) {
      clearInterval(card.pollTimer);
      card.pollTimer = null;
    }
  };

  const closeCard = (commentId: string) => {
    const card = openCards.get(commentId);
    if (!card) return;
    forgetOpenCard(drawerMainAgentId, commentId);
    stopCardPolling(card);
    card.el.remove();
    openCards.delete(commentId);
    if (focusedCardId === commentId) {
      const remaining = [...openCards.keys()];
      focusedCardId = remaining[remaining.length - 1] ?? null;
    }
    if (openCards.size === 0) {
      drawerMainAgentId = null;
    } else {
      layoutOpenCards();
    }
    scheduleRelayout();
  };

  const closeDrawer = (preserveRemembered = false) => {
    if (drawerMainAgentId) {
      if (preserveRemembered && openCards.size > 0) {
        rememberedOpenCardsByAgent.set(drawerMainAgentId, [...openCards.keys()]);
      } else if (!preserveRemembered) {
        rememberedOpenCardsByAgent.delete(drawerMainAgentId);
      }
    }
    for (const card of openCards.values()) {
      stopCardPolling(card);
      card.el.remove();
    }
    openCards.clear();
    emptyDrawerEl?.remove();
    emptyDrawerEl = null;
    drawerMainAgentId = null;
    focusedCardId = null;
    scheduleRelayout();
  };

  const scrollToAndFlashAnchor = (commentId: string) => {
    const entry = renderedAnchors.find((item) => item.comment.id === commentId);
    if (entry) {
      try {
        entry.message.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        // ignore
      }
    }
    flashCommentId = commentId;
    if (flashTimer !== null) clearTimeout(flashTimer);
    scheduleRelayout();
    flashTimer = setTimeout(() => {
      flashCommentId = null;
      flashTimer = null;
      scheduleRelayout();
    }, 1500);
  };

  /* ---------------- Data Loading ---------------- */

  const cardRenderSignature = (
    card: OpenCardState,
    comment: CommentView,
    msgs: CommentMessage[],
    isRunning: boolean,
  ): string => {
    const mathCount = card.thread ? Object.keys(card.thread.mathAssets).length : 0;
    return JSON.stringify([
      comment.id,
      comment.forkedAgentId ?? "",
      focusedCardId === comment.id,
      msgs.map((m) => `${m.key}:${m.role}:${m.text.length}`),
      isRunning,
      card.loading,
      card.sending,
      card.startingMerge,
      card.stopping,
      card.thread?.merge,
      card.error,
      mathCount,
    ]);
  };

  const fetchForAgent = (agentId: string, force = false) => {
    if (disposed || !agentId) return;
    if (!force && inflightFetches.has(agentId)) return;
    const seq = (fetchSeqByAgent.get(agentId) ?? 0) + 1;
    fetchSeqByAgent.set(agentId, seq);
    inflightFetches.add(agentId);
    void bridge
      .loadComments(agentId)
      .then((list) => {
        if (disposed) return;
        // Ignore stale responses overtaken by a newer fetch or local create/delete.
        if ((fetchSeqByAgent.get(agentId) ?? 0) !== seq) return;
        commentsByAgent.set(agentId, list);
        scheduleRelayout();
        if (drawerMainAgentId === agentId && openCards.size > 0) {
          for (const card of [...openCards.values()]) {
            if (!list.some((c) => c.id === card.commentId)) {
              closeCard(card.commentId);
            } else {
              renderCard(card, { skipIfUnchanged: true });
            }
          }
          layoutOpenCards();
        }
      })
      .catch(() => {
        // Retry on next trigger
      })
      .finally(() => {
        if ((fetchSeqByAgent.get(agentId) ?? 0) === seq) {
          inflightFetches.delete(agentId);
        }
      });
  };

  const syncVisibleAgents = (force = false) => {
    const ids = activeMainAgentIdsOnScreen(bridge);
    for (const id of ids) {
      if (force || !commentsByAgent.has(id)) {
        fetchForAgent(id, force);
      }
    }
  };

  /* ---------------- Floating Feishu-Style Multi-Card Margin Stack ---------------- */

  const loadCardThread = async (commentId: string, silent = false) => {
    const card = openCards.get(commentId);
    if (disposed || !card) return;
    const epoch = card.threadEpoch;
    if (!silent) {
      card.loading = true;
      card.error = null;
      renderCard(card);
    }
    try {
      const payload = await bridge.getThread(commentId, resolveForegroundHex(card.el));
      if (disposed || openCards.get(commentId) !== card || card.threadEpoch !== epoch) return;
      const prevMsgCount = card.thread ? card.thread.messages.length : 0;
      const hadNewContent =
        payload.messages.length !== prevMsgCount ||
        payload.running !== Boolean(card.thread?.running);
      card.thread = payload;
      card.loading = false;
      card.error = null;
      // Keep list cache in sync
      const list = commentsByAgent.get(payload.comment.mainAgentId) ?? [];
      const exists = list.some((c) => c.id === payload.comment.id);
      const nextList = exists
        ? list.map((c) => (c.id === payload.comment.id ? payload.comment : c))
        : [...list, payload.comment];
      commentsByAgent.set(payload.comment.mainAgentId, nextList);
      scheduleRelayout();
      renderCard(card, {
        scrollMode: !silent ? "keep" : hadNewContent ? "follow-bottom" : "keep",
        skipIfUnchanged: silent,
      });

      if (payload.running || payload.merge.status === "merging" || payload.merge.status === "waitingForReply") {
        if (card.pollTimer === null) {
          card.pollTimer = setInterval(() => {
            if (openCards.has(commentId)) void loadCardThread(commentId, true);
          }, 1200);
        }
      } else {
        stopCardPolling(card);
      }
    } catch (err) {
      if (disposed || openCards.get(commentId) !== card || card.threadEpoch !== epoch) return;
      card.loading = false;
      card.error = err instanceof Error ? err.message : getStrings().loadingFailed;
      renderCard(card);
    }
  };

  /**
   * Position all open comment cards in the right-side margin next to the chat column.
   * Feishu/Google Docs collision layout:
   * - If enough vertical room exists, all open cards stay visible without overlapping.
   * - Focused card keeps priority closest to its annotated sentence; older/neighboring cards
   *   are pushed upward or downward around it so nothing overlaps.
   */
  const layoutOpenCards = () => {
    const margin = 12;
    const gap = 10;
    const maxW = Math.max(MIN_CARD_WIDTH, Math.min(960, window.innerWidth - margin * 2));
    const width = Math.max(MIN_CARD_WIDTH, Math.min(preferredCardWidth, maxW));
    const pane = findChatPaneRect(drawerMainAgentId, focusedCardId, renderedAnchors, bridge);

    let left: number;
    if (pane) {
      const preferredLeft = Math.round(pane.right + 8);
      if (preferredLeft + width <= window.innerWidth - margin) {
        left = preferredLeft;
      } else {
        // When user widens cards past the right margin, anchor to right edge and grow leftward smoothly
        left = Math.max(margin, window.innerWidth - width - margin);
      }
    } else {
      left = Math.max(margin, window.innerWidth - width - margin);
    }

    if (emptyDrawerEl) {
      emptyDrawerEl.style.width = `${width}px`;
      emptyDrawerEl.style.left = `${left}px`;
      emptyDrawerEl.style.top = `${pane ? Math.max(margin, Math.round(pane.top + 16)) : margin + 24}px`;
      emptyDrawerEl.style.right = "auto";
      emptyDrawerEl.style.bottom = "auto";
    }

    if (openCards.size === 0) return;

    const allComments = drawerMainAgentId ? commentsByAgent.get(drawerMainAgentId) ?? [] : [];
    const multi = openCards.size > 1;
    const availH = Math.max(240, window.innerHeight - margin * 2);
    const focusMaxH = multi ? Math.min(480, Math.floor(availH * 0.65)) : Math.min(640, availH);
    const otherMaxH = Math.min(300, Math.floor(availH * 0.42));

    interface LayoutItem {
      card: OpenCardState;
      idealY: number;
      createdAt: number;
      h: number;
    }

    const items: LayoutItem[] = [];
    for (const card of openCards.values()) {
      const isFocused = card.commentId === focusedCardId;
      const maxH = isFocused ? focusMaxH : otherMaxH;
      card.el.style.width = `${width}px`;
      card.el.style.left = `${left}px`;
      card.el.style.right = "auto";
      card.el.style.bottom = "auto";
      card.el.style.maxHeight = `${maxH}px`;
      card.el.style.zIndex = isFocused ? "2147483160" : "2147483150";
      card.el.style.borderColor = isFocused
        ? "var(--colors-border-accent, rgba(245, 158, 11, 0.55))"
        : "var(--colors-border, rgba(128, 128, 128, 0.25))";

      const anchor = renderedAnchors.find((a) => a.comment.id === card.commentId);
      const meta = card.thread?.comment ?? allComments.find((c) => c.id === card.commentId);
      const fallbackTop = pane ? Math.max(margin, Math.round(pane.top + 16)) : margin + 24;
      const idealY = anchor ? Math.round(anchor.bounds.top - 10) : fallbackTop;
      const h = card.el.offsetHeight || 200;
      items.push({ card, idealY, createdAt: meta?.createdAt ?? 0, h });
    }

    items.sort((a, b) => a.idealY - b.idealY || a.createdAt - b.createdAt);

    const k = items.length;
    const topBound = margin;
    const bottomBound = window.innerHeight - margin;
    const y = new Array<number>(k).fill(topBound);

    let focusIdx = items.findIndex((it) => it.card.commentId === focusedCardId);
    if (focusIdx < 0) focusIdx = k - 1;

    // 1. Place focused card closest to its sentence, clamped inside viewport
    y[focusIdx] = Math.max(
      topBound,
      Math.min(items[focusIdx].idealY, bottomBound - items[focusIdx].h),
    );

    // 2. Push older/upper cards upward so they don't overlap
    for (let i = focusIdx - 1; i >= 0; i -= 1) {
      const maxTop = y[i + 1] - gap - items[i].h;
      y[i] = Math.min(items[i].idealY, maxTop);
    }

    // 3. Push lower cards downward so they don't overlap
    for (let i = focusIdx + 1; i < k; i -= 1) {
      const minTop = y[i - 1] + items[i - 1].h + gap;
      y[i] = Math.max(items[i].idealY, minTop);
    }

    // 4. Use spare viewport space on the opposite side so as many cards as possible stay visible
    const totalHeight = items.reduce((sum, it) => sum + it.h, 0) + (k - 1) * gap;
    if (totalHeight <= availH) {
      if (y[0] < topBound) {
        y[0] = topBound;
        for (let i = 1; i < k; i += 1) {
          y[i] = Math.max(y[i], y[i - 1] + items[i - 1].h + gap);
        }
      }
      if (y[k - 1] + items[k - 1].h > bottomBound) {
        y[k - 1] = bottomBound - items[k - 1].h;
        for (let i = k - 2; i >= 0; i -= 1) {
          y[i] = Math.min(y[i], y[i + 1] - gap - items[i].h);
        }
      }
    } else {
      // Not enough room for all cards: still reclaim unused gap on the opposite side if any
      if (y[0] < topBound && y[k - 1] + items[k - 1].h < bottomBound) {
        const shift = Math.min(topBound - y[0], bottomBound - (y[k - 1] + items[k - 1].h));
        for (let i = 0; i < k; i += 1) y[i] += shift;
      } else if (y[k - 1] + items[k - 1].h > bottomBound && y[0] > topBound) {
        const shift = Math.min(y[k - 1] + items[k - 1].h - bottomBound, y[0] - topBound);
        for (let i = 0; i < k; i += 1) y[i] -= shift;
      }
    }

    for (let i = 0; i < k; i += 1) {
      items[i].card.el.style.top = `${Math.round(y[i])}px`;
    }
  };

  const createCardElement = (commentId: string): DomElement => {
    const panel = document.createElement("div");
    panel.setAttribute(UI_ROOT_ATTR, "drawer");
    Object.assign(panel.style, {
      position: "fixed",
      top: "24px",
      left: "12px",
      width: "370px",
      maxWidth: "calc(100vw - 24px)",
      maxHeight: "min(640px, calc(100vh - 24px))",
      zIndex: "2147483150",
      display: "flex",
      flexDirection: "column",
      borderRadius: "12px",
      border: "1px solid var(--colors-border-accent, rgba(245, 158, 11, 0.35))",
      background: "var(--colors-popover, #18181b)",
      color: "var(--colors-foreground, #f4f4f5)",
      boxShadow: "0 10px 30px rgba(0, 0, 0, 0.28)",
      font: "13px/1.5 system-ui, -apple-system, sans-serif",
      overflow: "hidden",
      transition: "border-color 120ms ease, box-shadow 120ms ease",
    });
    panel.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      if (focusedCardId !== commentId) {
        focusedCardId = commentId;
        layoutOpenCards();
        scheduleRelayout();
      }
    });
    panel.addEventListener("mouseup", (e) => e.stopPropagation());
    panel.addEventListener("click", (e) => {
      e.stopPropagation();
      const el = e.target as DomElement | null;
      const link = el && typeof el.closest === "function" ? el.closest("[data-copy-path]") : null;
      const copyPath = link?.getAttribute("data-copy-path");
      if (copyPath) {
        const nav = (globalThis as { navigator?: { clipboard?: { writeText?(t: string): Promise<void> } } }).navigator;
        if (nav?.clipboard?.writeText) {
          void nav.clipboard.writeText(copyPath).then(() => showToast("已复制文件路径")).catch(() => {});
        }
      }
    });
    document.body.appendChild(panel);
    return panel;
  };

  const openSingleCard = (mainAgentId: string, commentId: string) => {
    emptyDrawerEl?.remove();
    emptyDrawerEl = null;

    if (drawerMainAgentId && drawerMainAgentId !== mainAgentId) {
      closeDrawer(true);
    }
    drawerMainAgentId = mainAgentId;
    focusedCardId = commentId;
    rememberOpenCard(mainAgentId, commentId);

    let card = openCards.get(commentId);
    if (!card) {
      card = {
        commentId,
        el: createCardElement(commentId),
        thread: null,
        loading: false,
        sending: false,
        startingMerge: false,
        stopping: false,
        threadEpoch: 0,
        error: null,
        draftValue: "",
        lastRenderSig: "",
        pollTimer: null,
      };
      openCards.set(commentId, card);
      renderCard(card);
      void loadCardThread(commentId);
    } else {
      renderCard(card, { skipIfUnchanged: true });
      void loadCardThread(commentId, true);
    }
    layoutOpenCards();
    scheduleRelayout();
  };

  const showEmptyDrawer = (mainAgentId: string) => {
    drawerMainAgentId = mainAgentId;
    if (!emptyDrawerEl) {
      const panel = document.createElement("div");
      panel.setAttribute(UI_ROOT_ATTR, "drawer");
      Object.assign(panel.style, {
        position: "fixed",
        top: "24px",
        left: "12px",
        width: "340px",
        zIndex: "2147483150",
        display: "flex",
        flexDirection: "column",
        borderRadius: "12px",
        border: "1px solid var(--colors-border, rgba(128,128,128,0.25))",
        background: "var(--colors-popover, #18181b)",
        color: "var(--colors-foreground, #f4f4f5)",
        boxShadow: "0 10px 30px rgba(0, 0, 0, 0.25)",
        font: "13px/1.5 system-ui, -apple-system, sans-serif",
        overflow: "hidden",
      });
      panel.addEventListener("mousedown", (e) => e.stopPropagation());
      panel.addEventListener("click", (e) => e.stopPropagation());

      const hdr = document.createElement("div");
      Object.assign(hdr.style, {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "10px 12px",
        borderBottom: "1px solid var(--colors-border, rgba(128,128,128,0.18))",
      });
      const ttl = document.createElement("span");
      ttl.textContent = getStrings().pluginTitle;
      Object.assign(ttl.style, { fontSize: "12.5px", fontWeight: "600" });
      hdr.appendChild(ttl);
      const cls = document.createElement("div");
      cls.setAttribute("role", "button");
      cls.textContent = "✕";
      Object.assign(cls.style, { cursor: "pointer", padding: "2px 6px", fontSize: "12px" });
      cls.addEventListener("click", () => closeDrawer());
      hdr.appendChild(cls);
      panel.appendChild(hdr);

      const txt = document.createElement("div");
      txt.textContent = getStrings().emptyGuide;
      Object.assign(txt.style, {
        padding: "16px 14px",
        fontSize: "12.5px",
        lineHeight: "1.6",
        color: "var(--colors-foreground-muted, #71717a)",
      });
      panel.appendChild(txt);
      document.body.appendChild(panel);
      emptyDrawerEl = panel;
    }
    layoutOpenCards();
  };

  const openDrawer = (mainAgentId?: string, commentId?: string) => {
    hideHoverCard();
    hideSelectionBar();

    const resolvedAgentId =
      mainAgentId ||
      activeMainAgentIdsOnScreen(bridge)[0] ||
      bridge.resolveFallbackAgentId();
    if (!resolvedAgentId) return;

    if (commentId) {
      openSingleCard(resolvedAgentId, commentId);
      fetchForAgent(resolvedAgentId, true);
      return;
    }

    // Clicked the bottom "评论" pill without a specific comment: toggle open all (up to 6) / close all
    const list = commentsByAgent.get(resolvedAgentId) ?? [];
    if (list.length === 0) {
      showEmptyDrawer(resolvedAgentId);
      fetchForAgent(resolvedAgentId, true);
      return;
    }
    if (drawerMainAgentId === resolvedAgentId && openCards.size >= Math.min(list.length, 6)) {
      closeDrawer();
      return;
    }
    const toOpen = list.slice(-6);
    for (const c of toOpen) {
      openSingleCard(resolvedAgentId, c.id);
    }
    fetchForAgent(resolvedAgentId, true);
  };

  const renderCard = (
    card: OpenCardState,
    options?: {
      scrollMode?: "keep" | "follow-bottom" | "bottom";
      skipIfUnchanged?: boolean;
    },
  ) => {
    if (!drawerMainAgentId) return;

    const scrollMode = options?.scrollMode ?? "keep";
    const skipIfUnchanged = options?.skipIfUnchanged ?? false;

    const existingInput = card.el.querySelector("textarea") as unknown as DomTextArea | null;
    const hadFocus = existingInput && document.activeElement === existingInput;
    if (existingInput) card.draftValue = existingInput.value;

    const existingBody = card.el.querySelector('[data-drawer-body="1"]');
    const prevScrollTop = existingBody ? existingBody.scrollTop : 0;
    const wasAtBottom = existingBody
      ? existingBody.scrollHeight - existingBody.scrollTop - existingBody.clientHeight <= 36
      : true;

    const allComments = commentsByAgent.get(drawerMainAgentId) ?? [];
    const activeComment =
      card.thread?.comment ?? allComments.find((c) => c.id === card.commentId) ?? null;
    if (!activeComment) return;

    const msgs = card.thread
      ? card.thread.messages
      : [{ key: "init", role: "user" as const, text: activeComment.initialComment }];
    const isRunning = card.thread
      ? card.thread.running
      : activeComment.runtimeStatus === "running" || activeComment.runtimeStatus === "initializing";

    const sig = cardRenderSignature(card, activeComment, msgs, isRunning);
    if (skipIfUnchanged && sig === card.lastRenderSig) {
      return;
    }
    card.lastRenderSig = sig;

    card.el.innerHTML = "";

    const attachResizeHandle = (edge: "left" | "right") => {
      const handle = document.createElement("div");
      handle.setAttribute(UI_ROOT_ATTR, `resize-${edge}`);
      handle.setAttribute("title", getStrings().resizeTooltip);
      Object.assign(handle.style, {
        position: "absolute",
        top: "0",
        bottom: "0",
        [edge]: "0",
        width: "7px",
        cursor: "ew-resize",
        zIndex: "20",
        background: "transparent",
        transition: "background 120ms ease",
      });
      handle.addEventListener("mouseenter", () => {
        handle.style.background = "rgba(245, 158, 11, 0.28)";
      });
      handle.addEventListener("mouseleave", () => {
        if (!activeResize) handle.style.background = "transparent";
      });
      handle.addEventListener("dblclick", (e) => {
        e.preventDefault();
        e.stopPropagation();
        preferredCardWidth = DEFAULT_CARD_WIDTH;
        saveCardWidth(preferredCardWidth);
        layoutOpenCards();
      });
      handle.addEventListener("mousedown", (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        focusedCardId = card.commentId;
        const rect = card.el.getBoundingClientRect();
        activeResize = {
          edge,
          startX: e.clientX ?? 0,
          startWidth: rect.width || preferredCardWidth,
          prevUserSelect: document.body.style.userSelect || "",
          prevCursor: document.body.style.cursor || "",
          handle,
        };
        document.body.style.userSelect = "none";
        document.body.style.cursor = "ew-resize";
      });
      card.el.appendChild(handle);
    };
    attachResizeHandle("left");
    attachResizeHandle("right");

    const makeIconBtn = (
      label: string,
      title: string,
      onClick: () => void,
      hoverColor?: string,
    ): DomElement => {
      const btn = document.createElement("button");
      btn.setAttribute("type", "button");
      btn.setAttribute("title", title);
      btn.textContent = label;
      Object.assign(btn.style, {
        width: "22px",
        height: "22px",
        border: "0",
        padding: "0",
        background: "transparent",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "5px",
        cursor: "pointer",
        color: "var(--colors-foreground-muted, #71717a)",
        fontSize: "12px",
        flexShrink: "0",
        userSelect: "none",
      });
      btn.addEventListener("mouseenter", () => {
        btn.style.background = "var(--colors-interaction-highlight, rgba(128,128,128,0.14))";
        if (hoverColor) btn.style.color = hoverColor;
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.background = "transparent";
        btn.style.color = "var(--colors-foreground-muted, #71717a)";
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
      });
      return btn;
    };

    // 1. Single compact top bar: quoted sentence + minimal inline actions
    const topBar = document.createElement("div");
    Object.assign(topBar.style, {
      display: "flex",
      alignItems: "flex-start",
      justifyContent: "space-between",
      gap: "8px",
      padding: "9px 10px 8px 12px",
      borderBottom: "1px solid var(--colors-border, rgba(128,128,128,0.18))",
      background: "var(--colors-surface1, rgba(128,128,128,0.05))",
      flexShrink: "0",
    });

    const quoteLine = document.createElement("div");
    quoteLine.textContent = `“${truncateText(activeComment.anchor.selectedText, 100)}”`;
    quoteLine.setAttribute("title", getStrings().pluginTitle);
    Object.assign(quoteLine.style, {
      flex: "1",
      minWidth: "0",
      borderLeft: "2.5px solid #f59e0b",
      paddingLeft: "8px",
      fontSize: "12.5px",
      lineHeight: "1.45",
      color: "var(--colors-foreground-muted, #52525b)",
      cursor: "pointer",
      wordBreak: "break-word",
    });
    quoteLine.addEventListener("click", () => scrollToAndFlashAnchor(activeComment.id));
    topBar.appendChild(quoteLine);

    const actions = document.createElement("div");
    Object.assign(actions.style, {
      display: "flex",
      alignItems: "center",
      gap: "2px",
      flexShrink: "0",
    });

    const jumpToForkedSession = async (targetAgentId: string, targetWorkspaceId: string) => {
      const ok = await bridge.openAgent(targetAgentId, targetWorkspaceId);
      if (ok) {
        closeDrawer();
        return;
      }
      const tab = document.querySelector(`[data-testid="workspace-tab-agent_${targetAgentId}"]`);
      if (tab && typeof (tab as unknown as { click?: () => void }).click === "function") {
        (tab as unknown as { click: () => void }).click();
        closeDrawer();
        return;
      }
      const anyRow = document.querySelector(`[data-testid*="${targetAgentId}"]`);
      if (anyRow && typeof (anyRow as unknown as { click?: () => void }).click === "function") {
        (anyRow as unknown as { click: () => void }).click();
        closeDrawer();
        return;
      }
      showToast(getStrings().forkedToast);
    };

    const t = getStrings();
    const merge = card.thread?.merge;
    const merging = card.startingMerge || merge?.status === "merging" || merge?.status === "waitingForReply";
    const mergeBtn = makeIconBtn(merging ? "…" : "↩", merging ? t.merging : t.mergeTooltip, () => {
      if (merging || card.startingMerge) return;
      card.startingMerge = true;
      renderCard(card);
      void bridge.mergeComment(card.commentId)
        .then(() => loadCardThread(card.commentId, true))
        .catch((err) => showToast(err instanceof Error ? err.message : t.sendFailed))
        .finally(() => {
          card.startingMerge = false;
          if (openCards.get(card.commentId) === card) renderCard(card);
        });
    });
    mergeBtn.setAttribute("aria-label", t.mergeTooltip);
    if (merging) mergeBtn.setAttribute("disabled", "");
    actions.appendChild(mergeBtn);

    // Fork button
    let forking = false;
    const isForked = Boolean(activeComment.forkedAgentId);
    const forkBtn = makeIconBtn(
      "⑂",
      isForked ? t.forkTooltipJump : t.forkTooltipCreate,
      () => {
        if (activeComment.forkedAgentId) {
          void jumpToForkedSession(activeComment.forkedAgentId, activeComment.workspaceId);
          return;
        }
        if (forking) return;
        forking = true;
        void bridge
          .forkComment(activeComment.id)
          .then((res) => {
            forking = false;
            const ownerId = activeComment.mainAgentId;
            const list = commentsByAgent.get(ownerId) ?? [];
            commentsByAgent.set(
              ownerId,
              list.map((c) =>
                c.id === activeComment.id ? { ...c, forkedAgentId: res.agentId } : c,
              ),
            );
            if (card.thread) {
              card.thread = {
                ...card.thread,
                running: false,
                comment: { ...card.thread.comment, forkedAgentId: res.agentId },
              };
            }
            stopCardPolling(card);
            showToast(t.forkedToast);
            renderCard(card);
          })
          .catch((err) => {
            forking = false;
            card.error = err instanceof Error ? err.message : t.sendFailed;
            renderCard(card);
          });
      },
      "#3b82f6",
    );
    if (isForked) {
      forkBtn.style.color = "#3b82f6";
      forkBtn.style.background = "rgba(59, 130, 246, 0.14)";
    }
    actions.appendChild(forkBtn);

    // Confirm button: closes only THIS card while keeping the underline and other open cards
    actions.appendChild(
      makeIconBtn("✓", t.closeTooltip, () => closeCard(activeComment.id), "#22c55e"),
    );

    // Delete button: permanently removes this comment and its underline
    actions.appendChild(
      makeIconBtn(
        "⌫",
        t.deleteTooltip,
        () => {
          const deletingId = activeComment.id;
          const ownerId = activeComment.mainAgentId;
          void bridge
            .deleteComment(deletingId)
            .then(() => {
              const list = (commentsByAgent.get(ownerId) ?? []).filter((c) => c.id !== deletingId);
              commentsByAgent.set(ownerId, list);
              closeCard(deletingId);
            })
            .catch(() => {});
        },
        "#ef4444",
      ),
    );
    topBar.appendChild(actions);
    card.el.appendChild(topBar);

    if (merge && merge.status !== "idle") {
      const status = document.createElement("div");
      status.setAttribute("role", "status");
      status.textContent = merge.status === "waitingForReply" ? t.waitToMerge : merge.status === "merging" ? t.merging
        : merge.status === "sent" ? t.mergeSent : merge.error;
      Object.assign(status.style, {
        padding: "4px 12px", fontSize: "12px",
        color: merge.status === "failed" ? "#ef4444" : "var(--colors-foreground-muted, #71717a)",
      });
      card.el.appendChild(status);
    }

    // 2. If already forked, show redirect notice
    if (activeComment.forkedAgentId) {
      const forkedId = activeComment.forkedAgentId;
      const forkedBox = document.createElement("div");
      Object.assign(forkedBox.style, {
        padding: "16px 14px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        textAlign: "center",
        gap: "10px",
      });

      const notice = document.createElement("div");
      notice.textContent = t.forkedNotice;
      Object.assign(notice.style, {
        fontSize: "12.5px",
        color: "var(--colors-foreground-muted, #71717a)",
        lineHeight: "1.5",
      });
      forkedBox.appendChild(notice);

      const jumpBtn = document.createElement("div");
      jumpBtn.setAttribute("role", "button");
      jumpBtn.textContent = t.forkedJumpBtn;
      Object.assign(jumpBtn.style, {
        padding: "6px 14px",
        borderRadius: "8px",
        background: "rgba(59, 130, 246, 0.14)",
        border: "1px solid rgba(59, 130, 246, 0.35)",
        color: "#3b82f6",
        fontSize: "12.5px",
        fontWeight: "600",
        cursor: "pointer",
      });
      jumpBtn.addEventListener("mouseenter", () => {
        jumpBtn.style.background = "rgba(59, 130, 246, 0.24)";
      });
      jumpBtn.addEventListener("mouseleave", () => {
        jumpBtn.style.background = "rgba(59, 130, 246, 0.14)";
      });
      jumpBtn.addEventListener("click", () => {
        void jumpToForkedSession(forkedId, activeComment.workspaceId);
      });
      forkedBox.appendChild(jumpBtn);

      card.el.appendChild(forkedBox);
      layoutOpenCards();
      return;
    }

    // 2. Threaded messages
    const body = document.createElement("div");
    body.setAttribute("data-drawer-body", "1");
    Object.assign(body.style, {
      flex: "1 1 auto",
      minHeight: "56px",
      overflowY: "auto",
      padding: "10px 12px",
      display: "flex",
      flexDirection: "column",
      gap: "10px",
    });

    msgs.forEach((msg) => {
      const isAuthor = msg.role === "assistant";
      const isErr = msg.role === "error";
      const row = document.createElement("div");
      Object.assign(row.style, {
        display: "flex",
        flexDirection: "column",
        gap: "3px",
        paddingLeft: isAuthor ? "10px" : "0",
        borderLeft: isAuthor ? "2px solid rgba(245, 158, 11, 0.45)" : "none",
      });

      const badge = document.createElement("div");
      badge.textContent = isErr ? t.badgeError : isAuthor ? t.badgeAuthor : t.badgeMe;
      Object.assign(badge.style, {
        fontSize: "11px",
        fontWeight: "600",
        color: isErr ? "#ef4444" : isAuthor ? "#f59e0b" : "var(--colors-foreground-muted, #71717a)",
      });
      row.appendChild(badge);

      const content = document.createElement("div");
      Object.assign(content.style, {
        fontSize: "13px",
        lineHeight: "1.55",
        color: isErr ? "#ef4444" : "var(--colors-foreground)",
        wordBreak: "break-word",
        userSelect: "text",
      });
      if (isAuthor) {
        content.innerHTML = renderRichMarkdown(msg.text, card.thread?.mathAssets ?? {});
      } else {
        content.textContent = msg.text;
        content.style.whiteSpace = "pre-wrap";
      }
      row.appendChild(content);
      body.appendChild(row);
    });

    if (isRunning) {
      const thinking = document.createElement("div");
      thinking.textContent = t.authorReplying;
      Object.assign(thinking.style, {
        fontSize: "12px",
        color: "#f59e0b",
        paddingLeft: "10px",
      });
      body.appendChild(thinking);
    } else if (card.loading && msgs.length <= 1) {
      const loadingEl = document.createElement("div");
      loadingEl.textContent = "…";
      Object.assign(loadingEl.style, {
        fontSize: "12px",
        color: "var(--colors-foreground-muted, #71717a)",
      });
      body.appendChild(loadingEl);
    }

    if (card.error) {
      const errEl = document.createElement("div");
      errEl.textContent = card.error;
      Object.assign(errEl.style, { fontSize: "12px", color: "#ef4444" });
      body.appendChild(errEl);
    }

    card.el.appendChild(body);
    if (scrollMode === "bottom" || (scrollMode === "follow-bottom" && wasAtBottom)) {
      body.scrollTop = body.scrollHeight;
    } else if (existingBody) {
      body.scrollTop = prevScrollTop;
    }

    // 3. Compact follow-up input row
    const footer = document.createElement("div");
    Object.assign(footer.style, {
      padding: "8px 10px",
      borderTop: "1px solid var(--colors-border, rgba(128,128,128,0.18))",
      display: "flex",
      alignItems: "flex-end",
      gap: "6px",
      flexShrink: "0",
    });

    const textarea = document.createElement("textarea") as unknown as DomTextArea;
    textarea.rows = 1;
    textarea.value = card.draftValue;
    textarea.placeholder = t.followUpPlaceholder;
    Object.assign(textarea.style, {
      flex: "1",
      minWidth: "0",
      boxSizing: "border-box",
      resize: "none",
      minHeight: "34px",
      maxHeight: "100px",
      padding: "7px 9px",
      borderRadius: "8px",
      border: "1px solid var(--colors-border, rgba(128,128,128,0.24))",
      background: "var(--colors-surface0, transparent)",
      color: "var(--colors-foreground)",
      font: "12.5px/1.4 system-ui, -apple-system, sans-serif",
      outline: "none",
    });
    textarea.addEventListener("input", () => {
      card.draftValue = textarea.value;
    });
    footer.appendChild(textarea);

    const doReply = async (mergeAfterReply = false) => {
      if (card.sending || card.stopping || (mergeAfterReply && merging)) return;
      const text = textarea.value.trim();
      if (!text) return;
      card.sending = true;
      card.threadEpoch++;
      textarea.value = "";
      card.draftValue = "";
      card.error = null;
      focusedCardId = card.commentId;
      const previousThread = card.thread;
      if (card.thread) {
        card.thread = {
          ...card.thread,
          running: true,
          merge: mergeAfterReply ? { status: "waitingForReply" } : card.thread.merge,
          messages: [
            ...card.thread.messages,
            { key: `opt:${Date.now()}`, role: "user", text },
          ],
        };
      }
      renderCard(card, { scrollMode: "bottom" });
      try {
        await bridge.replyComment(activeComment.id, text, mergeAfterReply);
        card.sending = false;
        void loadCardThread(activeComment.id, true);
        if (openCards.get(card.commentId) === card && card.pollTimer === null) {
          card.pollTimer = setInterval(() => {
            if (openCards.has(activeComment.id)) void loadCardThread(activeComment.id, true);
          }, 1200);
        }
      } catch (err) {
        card.sending = false;
        card.thread = previousThread;
        const curInput = card.el.querySelector("textarea") as unknown as DomTextArea | null;
        if (curInput && !curInput.value) curInput.value = text;
        card.draftValue = curInput?.value || text;
        card.error = err instanceof Error ? err.message : t.sendFailed;
        renderCard(card);
      }
    };

    const stopReply = async () => {
      if (card.stopping) return;
      card.stopping = true;
      card.error = null;
      renderCard(card);
      try {
        const running = await bridge.cancelComment(activeComment.id);
        card.threadEpoch++;
        if (card.thread) card.thread = { ...card.thread, running };
        void loadCardThread(activeComment.id, true);
      } catch (err) {
        showToast(err instanceof Error ? err.message : t.stopFailed);
      } finally {
        card.stopping = false;
        if (openCards.get(card.commentId) === card) renderCard(card);
      }
    };

    const actionBtn = document.createElement("button");
    actionBtn.setAttribute("type", "button");
    if (card.stopping) actionBtn.setAttribute("disabled", "");
    actionBtn.textContent = card.stopping ? t.stopping : isRunning ? t.stopBtn : card.sending ? t.sendingBtn : t.sendBtn;
    Object.assign(actionBtn.style, {
      padding: "6px 10px",
      borderRadius: "7px",
      border: "0",
      background: isRunning ? "var(--colors-surface2, rgba(128,128,128,0.18))" : "#f59e0b",
      color: isRunning ? "var(--colors-foreground)" : "#111827",
      fontWeight: "600",
      fontSize: "12px",
      cursor: "pointer",
      flexShrink: "0",
      whiteSpace: "nowrap",
    });
    actionBtn.addEventListener("click", () => {
      if (isRunning) {
        void stopReply();
      } else {
        void doReply();
      }
    });

    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeCard(activeComment.id);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        void doReply();
      }
    });

    footer.appendChild(actionBtn);
    const combined = document.createElement("button") as DomElement & { disabled: boolean };
    combined.setAttribute("type", "button");
    combined.setAttribute("title", t.waitToMerge);
    combined.textContent = t.replyAndMerge;
    Object.assign(combined.style, {
      border: "1px solid var(--colors-border, rgba(128,128,128,0.3))", borderRadius: "7px",
      padding: "5px 8px", fontSize: "12px", color: "var(--colors-foreground)",
      background: "transparent", whiteSpace: "nowrap", flexShrink: "0",
    });
    const updateCombined = () => {
      combined.disabled = !textarea.value.trim() || card.sending || card.stopping || merging;
      combined.style.opacity = combined.disabled ? "0.5" : "1";
      combined.style.cursor = combined.disabled ? "default" : "pointer";
    };
    updateCombined();
    textarea.addEventListener("input", updateCombined);
    combined.addEventListener("click", () => void doReply(true));
    footer.appendChild(combined);
    card.el.appendChild(footer);

    layoutOpenCards();
    if (hadFocus) {
      textarea.focus();
    }
  };

  /* ---------------- Underline Rendering ---------------- */

  const relayoutUnderlines = () => {
    layoutFrame = null;
    if (disposed) return;

    overlayLayer.innerHTML = "";
    renderedAnchors = [];

    const visibleAgents = activeMainAgentIdsOnScreen(bridge);
    const visibleKey = visibleAgents.join(",");
    const switchedSessions = visibleKey !== lastVisibleAgentsKey;
    if (switchedSessions) {
      lastVisibleAgentsKey = visibleKey;
    }

    // Automatically hide (while remembering) open comment cards when switching to another session
    if (
      (openCards.size > 0 || emptyDrawerEl) &&
      drawerMainAgentId &&
      visibleAgents.length > 0 &&
      !visibleAgents.includes(drawerMainAgentId)
    ) {
      closeDrawer(true);
      hideHoverCard();
      hideSelectionBar();
      hideComposer();
    }

    for (const id of visibleAgents) {
      if (switchedSessions || !commentsByAgent.has(id)) {
        fetchForAgent(id, switchedSessions);
      }
    }

    // Restore remembered open cards when returning to a session
    if (switchedSessions && openCards.size === 0 && visibleAgents.length > 0) {
      for (const id of visibleAgents) {
        const saved = rememberedOpenCardsByAgent.get(id);
        if (saved && saved.length > 0) {
          for (const cid of saved) {
            openSingleCard(id, cid);
          }
          break;
        }
      }
    }

    const messageNodes = document.querySelectorAll(MESSAGE_SELECTOR);
    const messagesByAgent = new Map<string, DomElement[]>();
    for (let i = 0; i < messageNodes.length; i += 1) {
      const msg = messageNodes[i];
      if (!isVisible(msg)) continue;
      const agentId = agentIdOf(msg, bridge);
      if (!agentId) continue;
      const bucket = messagesByAgent.get(agentId) ?? [];
      bucket.push(msg);
      messagesByAgent.set(agentId, bucket);
    }

    const panes = visibleChatPaneRoots();
    for (const pane of panes) {
      const agentId = agentIdOf(pane, bridge);
      if (!agentId) continue;
      const bucket = messagesByAgent.get(agentId) ?? [];
      if (!bucket.includes(pane)) bucket.push(pane);
      messagesByAgent.set(agentId, bucket);
    }

    for (const [agentId, messages] of messagesByAgent) {
      const comments = commentsByAgent.get(agentId);
      if (!comments || comments.length === 0) continue;

      for (const comment of comments) {
        let matchedMsg: DomElement | null = null;
        let matchedRanges: DomRange[] = [];
        const fp = comment.anchor.messageFingerprint.slice(0, 40);

        for (let m = messages.length - 1; m >= 0; m -= 1) {
          const msg = messages[m];
          const text = (msg.textContent ?? "").replace(/\s+/g, " ");
          if (fp && text.includes(fp)) {
            const ranges = findAnchorRangesInMessage(msg, comment.anchor);
            if (ranges.length > 0) {
              matchedMsg = msg;
              matchedRanges = ranges;
              break;
            }
          }
        }
        if (matchedRanges.length === 0) {
          for (let m = messages.length - 1; m >= 0; m -= 1) {
            const ranges = findAnchorRangesInMessage(messages[m], comment.anchor);
            if (ranges.length > 0) {
              matchedMsg = messages[m];
              matchedRanges = ranges;
              break;
            }
          }
        }
        if (!matchedMsg || matchedRanges.length === 0) continue;

        const clip = findScrollClipBounds(matchedMsg);
        const validRects: DomRect[] = [];
        for (const range of matchedRanges) {
          const rawRects = range.getClientRects();
          for (let rIdx = 0; rIdx < rawRects.length; rIdx += 1) {
            const r = rawRects[rIdx];
            if (r.width < 2 || r.height < 2) continue;
            if (r.bottom < clip.top + 4 || r.top > clip.bottom - 4) continue;
            validRects.push(r);
          }
        }
        if (validRects.length === 0) continue;

        const isHovered = hoveredCommentId === comment.id;
        const isActiveInDrawer = openCards.has(comment.id);
        const isFlashed = flashCommentId === comment.id;
        const isRunning = comment.runtimeStatus === "running";

        for (const r of validRects) {
          const line = document.createElement("div");
          line.setAttribute(UI_ROOT_ATTR, "underline");
          Object.assign(line.style, {
            position: "fixed",
            left: `${r.left}px`,
            top: `${r.top}px`,
            width: `${r.width}px`,
            height: `${r.height}px`,
            boxSizing: "border-box",
            borderBottom: isRunning
              ? "2px dashed #f59e0b"
              : isHovered || isActiveInDrawer || isFlashed
                ? "2px solid #f59e0b"
                : "2px solid rgba(245, 158, 11, 0.72)",
            background: isFlashed
              ? "rgba(245, 158, 11, 0.25)"
              : isHovered || isActiveInDrawer
                ? "rgba(245, 158, 11, 0.12)"
                : "transparent",
            borderRadius: "2px",
            pointerEvents: "none",
            transition: "background 120ms ease, border-color 120ms ease",
          });
          overlayLayer.appendChild(line);
        }

        renderedAnchors.push({
          comment,
          message: matchedMsg,
          rects: validRects,
          bounds: unionRects(validRects),
        });
      }
    }

    if (selectionBar && activeSelection) {
      placeSelectionBar();
    }
    if (openCards.size > 0 || emptyDrawerEl) {
      layoutOpenCards();
    }
  };

  const scheduleRelayout = () => {
    if (disposed || layoutFrame !== null) return;
    layoutFrame = window.requestAnimationFrame(relayoutUnderlines);
  };

  /* ---------------- Hover Expand Popover ---------------- */

  const showHoverCard = (entry: RenderedAnchor) => {
    clearHoverTimer();
    if (hoveredCommentId === entry.comment.id && hoverCard) return;

    hoverCard?.remove();
    hoveredCommentId = entry.comment.id;
    scheduleRelayout();

    const card = document.createElement("div");
    card.setAttribute(UI_ROOT_ATTR, "hover-card");
    Object.assign(card.style, {
      position: "fixed",
      zIndex: "2147483100",
      display: "flex",
      alignItems: "center",
      gap: "8px",
      maxWidth: "340px",
      padding: "6px 8px 6px 10px",
      borderRadius: "10px",
      border: "1px solid var(--colors-border-accent, rgba(245,158,11,0.45))",
      background: "var(--colors-popover, #1e1e22)",
      color: "var(--colors-foreground, #f4f4f5)",
      boxShadow: "0 8px 24px rgba(0, 0, 0, 0.24)",
      font: "12.5px/1.4 system-ui, -apple-system, sans-serif",
      userSelect: "none",
    });

    const dot = document.createElement("span");
    Object.assign(dot.style, {
      width: "7px",
      height: "7px",
      borderRadius: "999px",
      flexShrink: "0",
      background: entry.comment.runtimeStatus === "running" ? "#3b82f6" : "#f59e0b",
    });
    card.appendChild(dot);

    const preview = document.createElement("div");
    Object.assign(preview.style, {
      flex: "1",
      minWidth: "0",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      color: "var(--colors-foreground, #f4f4f5)",
    });
    const pt = getStrings();
    const statusHint = entry.comment.forkedAgentId
      ? pt.previewForked
      : entry.comment.runtimeStatus === "running"
        ? pt.previewReplying
        : entry.comment.replyCount > 0
          ? ` · ${pt.mobileReplyCount(entry.comment.replyCount)}`
          : "";
    preview.textContent = `${truncateText(entry.comment.initialComment, 28)}${statusHint}`;
    card.appendChild(preview);

    const expandBtn = document.createElement("div");
    expandBtn.setAttribute("role", "button");
    expandBtn.textContent = entry.comment.forkedAgentId ? pt.previewViewFork : pt.previewExpand;
    Object.assign(expandBtn.style, {
      flexShrink: "0",
      padding: "3px 9px",
      borderRadius: "6px",
      background: "rgba(245, 158, 11, 0.18)",
      color: "#f59e0b",
      fontWeight: "600",
      fontSize: "12px",
      cursor: "pointer",
      whiteSpace: "nowrap",
    });
    expandBtn.addEventListener("mouseenter", () => {
      expandBtn.style.background = "rgba(245, 158, 11, 0.3)";
    });
    expandBtn.addEventListener("mouseleave", () => {
      expandBtn.style.background = "rgba(245, 158, 11, 0.18)";
    });
    expandBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    expandBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const target = entry.comment;
      hideHoverCard();
      openDrawer(target.mainAgentId, target.id);
    });
    card.appendChild(expandBtn);

    card.addEventListener("mouseenter", () => clearHoverTimer());
    card.addEventListener("mouseleave", () => scheduleHideHoverCard());

    document.body.appendChild(card);
    hoverCard = card;

    const cardW = card.offsetWidth || 240;
    const cardH = card.offsetHeight || 34;
    const above = entry.bounds.top - cardH - 6;
    const top = above >= GAP ? above : entry.bounds.bottom + 6;
    const left = entry.bounds.left + entry.bounds.width / 2 - cardW / 2;
    card.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - cardW - GAP))}px`;
    card.style.top = `${Math.max(GAP, Math.min(top, window.innerHeight - cardH - GAP))}px`;
  };

  /* ---------------- Selection Bar & Inline Comment Composer ---------------- */

  /**
   * Locate Paseo's native selection toolbar ("复制 | 添加到对话" / "Copy | Add to chat")
   * near the current selection so we can dock our "评论" pill on the exact same row,
   * whether Paseo placed its bar above or below the selection.
   */
  const isFloatingElement = (el: DomElement): boolean => {
    if (typeof window.getComputedStyle !== "function") return true;
    let cur: DomElement | null = el;
    for (let depth = 0; cur && cur !== document.body && depth < 6; depth += 1) {
      const pos = window.getComputedStyle(cur).position;
      if (pos === "fixed" || pos === "absolute") return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const findNativeSelectionBarRect = (selRect: DomRect): DomRect | null => {
    // Find the button/label for "添加到对话" / "Add to chat" outside our plugin UI and outside chat text
    const nodes = document.querySelectorAll('div, span, button, [role="button"]');
    let best: { rect: DomRect; dist: number; area: number } | null = null;

    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node.getAttribute(UI_ROOT_ATTR) !== null || isInsidePluginUi(node)) continue;
      const ownText = (node.textContent ?? "").trim();
      if (
        ownText !== "添加到对话" &&
        ownText !== "Add to chat" &&
        ownText !== "Add to Chat" &&
        ownText !== "Quote"
      ) {
        continue;
      }
      // Walk up a few ancestors to find the enclosing pill container holding both Copy and Add-to-chat
      let container: DomElement | null = node.parentElement;
      for (let depth = 0; container && container !== document.body && depth < 6; depth += 1) {
        const t = (container.textContent ?? "").trim();
        if (t.length <= 48 && (t.includes("复制") || t.includes("Copy"))) {
          const r = container.getBoundingClientRect();
          if (
            r.width >= 90 &&
            r.width <= 460 &&
            r.height >= 24 &&
            r.height <= 68 &&
            isFloatingElement(container)
          ) {
            const vDist = Math.min(
              Math.abs(r.top - selRect.bottom),
              Math.abs(selRect.top - r.bottom),
            );
            const hOverlap =
              r.right >= selRect.left - 160 && r.left <= selRect.right + 160;
            if (vDist <= 80 && hOverlap) {
              const area = r.width * r.height;
              if (!best || vDist < best.dist - 4 || (Math.abs(vDist - best.dist) <= 4 && area < best.area)) {
                best = { rect: r, dist: vDist, area };
              }
            }
          }
          break;
        }
        container = container.parentElement;
      }
    }
    return best?.rect ?? null;
  };

  const placeSelectionBar = () => {
    if (!selectionBar || !activeSelection) return;
    const rect = activeSelection.range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      hideSelectionBar();
      return;
    }

    const nativeRect = findNativeSelectionBarRect(rect);
    if (nativeRect) {
      selectionBar.style.height = `${Math.round(nativeRect.height)}px`;
      const w = selectionBar.offsetWidth || 86;
      const rightSlot = nativeRect.right + 6;
      const left =
        rightSlot + w <= window.innerWidth - GAP
          ? rightSlot
          : Math.max(GAP, nativeRect.left - w - 6);
      selectionBar.style.left = `${Math.round(left)}px`;
      selectionBar.style.top = `${Math.round(nativeRect.top)}px`;
      selectionBar.style.visibility = "visible";
      return;
    }

    // Fallback when native toolbar isn't shown: place above selection if room, else below.
    selectionBar.style.height = "34px";
    const w = selectionBar.offsetWidth || 86;
    const h = selectionBar.offsetHeight || 34;
    const above = rect.top - h - GAP;
    const top = above >= GAP ? above : rect.bottom + GAP;
    const left = rect.left + rect.width / 2 - w / 2;
    selectionBar.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - w - GAP))}px`;
    selectionBar.style.top = `${Math.max(GAP, Math.min(top, window.innerHeight - h - GAP))}px`;
    selectionBar.style.visibility =
      rect.bottom < 0 || rect.top > window.innerHeight ? "hidden" : "visible";
  };

  const openInlineComposer = (picked: PickedSelection) => {
    hideSelectionBar();
    hideHoverCard();
    hideComposer();

    const rect = picked.range.getBoundingClientRect();
    const card = document.createElement("div");
    card.setAttribute(UI_ROOT_ATTR, "composer");
    Object.assign(card.style, {
      position: "fixed",
      zIndex: "2147483200",
      width: "320px",
      maxWidth: "calc(100vw - 16px)",
      padding: "10px",
      borderRadius: "12px",
      border: "1px solid var(--colors-border-accent, rgba(245,158,11,0.45))",
      background: "var(--colors-popover, #1e1e22)",
      color: "var(--colors-foreground, #f4f4f5)",
      boxShadow: "0 12px 32px rgba(0, 0, 0, 0.3)",
      font: "13px/1.45 system-ui, -apple-system, sans-serif",
      display: "flex",
      flexDirection: "column",
      gap: "8px",
    });

    const quote = document.createElement("div");
    quote.textContent = `“${truncateText(picked.text, 90)}”`;
    Object.assign(quote.style, {
      padding: "4px 8px",
      borderLeft: "2.5px solid #f59e0b",
      background: "rgba(245, 158, 11, 0.08)",
      borderRadius: "0 6px 6px 0",
      fontSize: "12px",
      color: "var(--colors-foreground-muted, #a1a1aa)",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    });
    card.appendChild(quote);

    const ct = getStrings();
    const textarea = document.createElement("textarea") as unknown as DomTextArea;
    textarea.rows = 3;
    textarea.placeholder = ct.newCommentPlaceholder;
    Object.assign(textarea.style, {
      width: "100%",
      boxSizing: "border-box",
      resize: "vertical",
      minHeight: "64px",
      maxHeight: "160px",
      padding: "8px",
      borderRadius: "8px",
      border: "1px solid var(--colors-border, rgba(255,255,255,0.14))",
      background: "var(--colors-surface1, rgba(0,0,0,0.18))",
      color: "var(--colors-foreground, #f4f4f5)",
      font: "13px/1.45 system-ui, -apple-system, sans-serif",
      outline: "none",
    });
    card.appendChild(textarea);

    const footer = document.createElement("div");
    Object.assign(footer.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
    });

    const errorEl = document.createElement("div");
    Object.assign(errorEl.style, {
      fontSize: "11.5px",
      color: "#ef4444",
      flex: "1",
      minWidth: "0",
    });
    footer.appendChild(errorEl);

    const actions = document.createElement("div");
    Object.assign(actions.style, { display: "flex", gap: "6px", flexShrink: "0" });

    const cancelBtn = document.createElement("div");
    cancelBtn.setAttribute("role", "button");
    cancelBtn.textContent = ct.cancelBtn;
    Object.assign(cancelBtn.style, {
      padding: "4px 10px",
      borderRadius: "6px",
      border: "1px solid var(--colors-border, rgba(255,255,255,0.14))",
      color: "var(--colors-foreground-muted, #a1a1aa)",
      fontSize: "12px",
      cursor: "pointer",
    });
    cancelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideComposer();
    });
    actions.appendChild(cancelBtn);

    const submitBtn = document.createElement("div");
    submitBtn.setAttribute("role", "button");
    submitBtn.textContent = ct.submitCommentBtn;
    Object.assign(submitBtn.style, {
      padding: "4px 12px",
      borderRadius: "6px",
      background: "#f59e0b",
      color: "#111827",
      fontWeight: "600",
      fontSize: "12px",
      cursor: "pointer",
    });
    actions.appendChild(submitBtn);
    footer.appendChild(actions);
    card.appendChild(footer);

    let submitting = false;
    const submit = async () => {
      if (submitting) return;
      const commentText = textarea.value.trim();
      if (!commentText) {
        textarea.focus();
        return;
      }
      submitting = true;
      submitBtn.textContent = ct.submittingBtn;
      submitBtn.style.opacity = "0.7";
      errorEl.textContent = "";
      try {
        const created = await bridge.createComment(picked.agentId, picked.anchor, commentText);
        // Bump fetch seq so any older in-flight loadComments cannot overwrite this new comment.
        fetchSeqByAgent.set(picked.agentId, (fetchSeqByAgent.get(picked.agentId) ?? 0) + 1);
        const existing = commentsByAgent.get(picked.agentId) ?? [];
        if (!existing.some((c) => c.id === created.id)) {
          commentsByAgent.set(picked.agentId, [...existing, created]);
        }
        rememberOpenCard(picked.agentId, created.id);
        hideComposer();
        document.getSelection()?.removeAllRanges();
        scheduleRelayout();
        if (activeMainAgentIdsOnScreen(bridge).includes(picked.agentId)) {
          openDrawer(picked.agentId, created.id);
        }
      } catch (err) {
        submitting = false;
        submitBtn.textContent = ct.submitCommentBtn;
        submitBtn.style.opacity = "1";
        errorEl.textContent = err instanceof Error ? err.message : ct.commentFailed;
      }
    };

    submitBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void submit();
    });

    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        hideComposer();
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        void submit();
      }
    });

    card.addEventListener("mousedown", (e) => e.stopPropagation());
    card.addEventListener("mouseup", (e) => e.stopPropagation());

    document.body.appendChild(card);
    composerCard = card;

    const cardW = card.offsetWidth || 320;
    const cardH = card.offsetHeight || 168;
    const below = rect.bottom + GAP;
    const top =
      below + cardH <= window.innerHeight - GAP
        ? below
        : Math.max(GAP, rect.top - cardH - GAP);
    const left = rect.left + rect.width / 2 - cardW / 2;
    card.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - cardW - GAP))}px`;
    card.style.top = `${Math.max(GAP, Math.min(top, window.innerHeight - cardH - GAP))}px`;

    setTimeout(() => textarea.focus(), 0);
  };

  const showSelectionBar = (picked: PickedSelection) => {
    hideSelectionBar();
    activeSelection = picked;

    const bar = document.createElement("div");
    bar.setAttribute(UI_ROOT_ATTR, "selection-bar");
    bar.setAttribute("role", "toolbar");
    Object.assign(bar.style, {
      position: "fixed",
      zIndex: "2147483050",
      display: "flex",
      alignItems: "center",
      boxSizing: "border-box",
      height: "34px",
      padding: "0 4px",
      borderRadius: "999px",
      border: "1px solid var(--colors-border, rgba(255,255,255,0.16))",
      background: "var(--colors-popover, #1e1e22)",
      color: "var(--colors-foreground, #f4f4f5)",
      boxShadow: "0 6px 18px rgba(0, 0, 0, 0.24)",
      font: "12.5px/1 system-ui, -apple-system, sans-serif",
      userSelect: "none",
      whiteSpace: "nowrap",
    });

    const btn = document.createElement("div");
    btn.setAttribute("role", "button");
    btn.setAttribute("title", getStrings().selectionTooltip);
    btn.setAttribute("aria-label", getStrings().selectionTooltip);
    btn.innerHTML =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
      '<path d="M13 8H7"/><path d="M17 12H7"/></svg>';
    Object.assign(btn.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      width: "28px",
      height: "26px",
      borderRadius: "999px",
      cursor: "pointer",
    });
    btn.addEventListener("mouseenter", () => {
      btn.style.background = "var(--colors-interaction-highlight, rgba(255,255,255,0.08))";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.background = "transparent";
    });
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener("mouseup", (e) => e.stopPropagation());
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openInlineComposer(picked);
    });
    bar.appendChild(btn);

    document.body.appendChild(bar);
    selectionBar = bar;
    placeSelectionBar();
    // Re-align over the next ~300ms in case Paseo's native selection bar mounts asynchronously
    for (const delay of [20, 60, 140, 260]) {
      setTimeout(() => {
        if (selectionBar === bar) placeSelectionBar();
      }, delay);
    }
  };

  /* ---------------- Global Event Listeners ---------------- */

  const findAnchorAtPoint = (x: number, y: number): RenderedAnchor | null => {
    for (let i = renderedAnchors.length - 1; i >= 0; i -= 1) {
      const entry = renderedAnchors[i];
      for (const r of entry.rects) {
        if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 5) {
          return entry;
        }
      }
    }
    return null;
  };

  const checkSelection = () => {
    setTimeout(() => {
      if (disposed || composerCard) return;
      const picked = readSelection(bridge);
      if (picked) showSelectionBar(picked);
      else hideSelectionBar();
    }, 0);
  };

  const onMouseDown = (event: DomEvent) => {
    if (composerCard && !isInsidePluginUi(event.target)) {
      hideComposer();
    }
  };

  const onMouseUp = (event: DomEvent) => {
    if (activeResize) {
      endActiveResize();
      return;
    }
    if (event.button !== undefined && event.button !== 0) return;
    if (isInsidePluginUi(event.target)) return;
    checkSelection();
  };

  const onWindowBlur = () => {
    endActiveResize();
  };

  const onMouseMove = (event: DomEvent) => {
    if (activeResize) {
      // If mouse button was released outside the window or swallowed, stop resizing immediately.
      if (event.buttons !== undefined && (event.buttons & 1) === 0) {
        endActiveResize();
        return;
      }
      const x = event.clientX;
      if (x === undefined) return;
      const dx = x - activeResize.startX;
      const maxW = Math.max(MIN_CARD_WIDTH, Math.min(960, window.innerWidth - 24));
      const nextWidth = activeResize.edge === "left"
        ? activeResize.startWidth - dx
        : activeResize.startWidth + dx;
      preferredCardWidth = Math.max(MIN_CARD_WIDTH, Math.min(maxW, Math.round(nextWidth)));
      layoutOpenCards();
      return;
    }
    if (composerCard) return;
    if (isInsidePluginUi(event.target)) {
      if (hoverCard && hoverCard.contains(event.target)) clearHoverTimer();
      return;
    }
    const x = event.clientX;
    const y = event.clientY;
    if (x === undefined || y === undefined) return;
    const hit = findAnchorAtPoint(x, y);
    if (hit) {
      showHoverCard(hit);
    } else if (hoverCard) {
      scheduleHideHoverCard();
    }
  };

  const onClick = (event: DomEvent) => {
    if (composerCard || isInsidePluginUi(event.target)) return;
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
    const x = event.clientX;
    const y = event.clientY;
    if (x === undefined || y === undefined) return;
    const hit = findAnchorAtPoint(x, y);
    if (hit) {
      hideHoverCard();
      openDrawer(hit.comment.mainAgentId, hit.comment.id);
    }
  };

  const onKeyDown = (event: DomEvent) => {
    if (event.key === "Escape") {
      if (composerCard) {
        hideComposer();
        return;
      }
      if (selectionBar) {
        hideSelectionBar();
        return;
      }
      if (hoverCard) {
        hideHoverCard();
        return;
      }
      if (focusedCardId && openCards.has(focusedCardId)) {
        closeCard(focusedCardId);
      } else if (openCards.size > 0 || emptyDrawerEl) {
        closeDrawer();
      }
      return;
    }
    if (!selectionBar || !activeSelection) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (isEditable(document.activeElement)) return;
    if (event.key?.toLowerCase() === "c") {
      event.preventDefault();
      event.stopPropagation();
      openInlineComposer(activeSelection);
    }
  };

  const onKeyUp = (event: DomEvent) => {
    if (event.shiftKey || event.key === "Shift") checkSelection();
  };

  let selectionChangeTimer: ReturnType<typeof setTimeout> | null = null;
  const onSelectionChange = () => {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed) {
      if (selectionBar) hideSelectionBar();
      return;
    }
    if (selectionChangeTimer !== null) clearTimeout(selectionChangeTimer);
    selectionChangeTimer = setTimeout(() => {
      selectionChangeTimer = null;
      if (!disposed && !composerCard) checkSelection();
    }, 180);
  };

  const onTouchEnd = (event: DomEvent) => {
    if (isInsidePluginUi(event.target)) return;
    setTimeout(() => {
      if (!disposed && !composerCard) checkSelection();
    }, 80);
  };

  const onScrollOrResize = () => {
    if (hoverCard) hideHoverCard();
    scheduleRelayout();
  };

  const onRouteChange = () => {
    scheduleRelayout();
  };

  document.addEventListener("mousedown", onMouseDown, true);
  document.addEventListener("mouseup", onMouseUp, true);
  document.addEventListener("touchend", onTouchEnd);
  document.addEventListener("mousemove", onMouseMove);
  document.addEventListener("click", onClick);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("keyup", onKeyUp);
  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("scroll", onScrollOrResize, true);
  window.addEventListener("resize", onScrollOrResize);
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("popstate", onRouteChange);
  window.addEventListener("hashchange", onRouteChange);

  const observer = new MutationObserver(() => {
    scheduleRelayout();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const unsubscribeChanges = bridge.subscribeChanges((mainAgentId) => {
    fetchForAgent(mainAgentId, true);
    if (drawerMainAgentId === mainAgentId && openCards.size > 0) {
      for (const commentId of openCards.keys()) {
        void loadCardThread(commentId, true);
      }
    }
  });

  const pollTimer = setInterval(() => {
    if (disposed) return;
    syncVisibleAgents(true);
  }, 5000);

  syncVisibleAgents(true);
  scheduleRelayout();

  const dispose = () => {
    disposed = true;
    endActiveResize();
    clearInterval(pollTimer);
    if (flashTimer !== null) clearTimeout(flashTimer);
    if (selectionChangeTimer !== null) clearTimeout(selectionChangeTimer);
    clearHoverTimer();
    if (layoutFrame !== null) window.cancelAnimationFrame(layoutFrame);
    unsubscribeChanges();
    observer.disconnect();
    document.removeEventListener("mousedown", onMouseDown, true);
    document.removeEventListener("mouseup", onMouseUp, true);
    document.removeEventListener("touchend", onTouchEnd);
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("click", onClick);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("keyup", onKeyUp);
    document.removeEventListener("selectionchange", onSelectionChange);
    document.removeEventListener("scroll", onScrollOrResize, true);
    window.removeEventListener("resize", onScrollOrResize);
    window.removeEventListener("blur", onWindowBlur);
    window.removeEventListener("popstate", onRouteChange);
    window.removeEventListener("hashchange", onRouteChange);
    hideSelectionBar();
    hideComposer();
    hideHoverCard();
    closeDrawer();
    overlayLayer.remove();
  };

  return { openDrawer, closeDrawer, dispose };
}
