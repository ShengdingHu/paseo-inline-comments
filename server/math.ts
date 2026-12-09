import type { RenderedMath } from "../shared/contracts";
import { closeDaemonBridge, invokeSiblingPluginRpc } from "./daemon-bridge";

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

export function closeMathBridge(): void {
  closeDaemonBridge();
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
