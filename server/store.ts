import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CommentAnchor, CommentStatus } from "../shared/contracts";

export interface CommentRecord {
  id: string;
  mainAgentId: string;
  workspaceId: string;
  backingAgentId: string;
  forkedAgentId?: string | null;
  provider: string;
  model: string;
  anchor: CommentAnchor;
  initialComment: string;
  lastMergedFeedback?: string;
  pendingMerge?: { digest: string; text: string };
  status: CommentStatus;
  createdAt: number;
  updatedAt: number;
}

interface PersistedData {
  version: 1;
  comments: CommentRecord[];
}

const DATA_DIR = join(homedir(), ".paseo", "plugin-data", "paseo-inline-comments");
const DATA_FILE = join(DATA_DIR, "comments.json");
const SAVE_DEBOUNCE_MS = 250;

const records = new Map<string, CommentRecord>();
let loadedPromise: Promise<void> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;
let writeQueue = Promise.resolve();

export function ensureLoaded(): Promise<void> {
  loadedPromise ??= (async () => {
    try {
      const raw = await readFile(DATA_FILE, "utf8");
      const parsed = JSON.parse(raw) as PersistedData;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.comments)) return;
      for (const item of parsed.comments) {
        if (!item?.id || !item.mainAgentId || !item.backingAgentId || !item.anchor?.selectedText) {
          continue;
        }
        records.set(item.id, {
          ...item,
          status: item.status === "resolved" ? "resolved" : "open",
        });
      }
    } catch {
      // First run or missing file: start empty.
    }
  })();
  return loadedPromise;
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flushSave().catch((err) => console.error("[paseo-inline-comments] failed to persist comments:", err));
  }, SAVE_DEBOUNCE_MS);
}

export async function flushSave(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const save = writeQueue.then(async () => {
    await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    const payload: PersistedData = {
      version: 1,
      comments: [...records.values()],
    };
    const tmp = `${DATA_FILE}.tmp`;
    await writeFile(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(tmp, DATA_FILE);
  });
  writeQueue = save.catch(() => undefined);
  return save;
}

export function newCommentId(): string {
  seq += 1;
  return `cmt_${Date.now().toString(36)}_${seq.toString(36)}`;
}

export function listByMainAgent(mainAgentId: string): CommentRecord[] {
  return [...records.values()]
    .filter((item) => item.mainAgentId === mainAgentId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function getComment(commentId: string): CommentRecord | undefined {
  return records.get(commentId);
}

export function upsertComment(record: CommentRecord): void {
  records.set(record.id, record);
  scheduleSave();
}

export function removeComment(commentId: string): boolean {
  const existed = records.delete(commentId);
  if (existed) scheduleSave();
  return existed;
}
