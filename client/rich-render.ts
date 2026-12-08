import type { RenderedMath } from "../shared/contracts";

/**
 * Markdown + LaTeX math HTML renderer for the floating comment drawer.
 * Supports headings, lists, numbered lists, blockquotes, tables, code blocks,
 * bold/italic/inline code (including nested `**\`code\`**`), http/file/paseo/conversation links,
 * and MathJax PNG formulas rendered by `advanced-markdown`.
 */

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function mathKey(expr: string, display: boolean): string {
  return `${display ? "D" : "I"}:${expr.trim()}`;
}

function renderMathImg(asset: RenderedMath, display: boolean): string {
  const scale = display ? 0.92 : 0.86;
  const w = Math.max(4, Math.round(asset.width * scale * 10) / 10);
  const h = Math.max(4, Math.round(asset.height * scale * 10) / 10);
  if (display) {
    return `<div style="margin:6px 0;padding:4px 0;overflow-x:auto;text-align:center;"><img src="data:image/png;base64,${asset.png}" style="width:${w}px;height:${h}px;max-width:100%;height:auto;display:inline-block;" /></div>`;
  }
  const descent = Math.max(0, (asset.height - asset.baseline) * scale);
  const vShift = Math.round(descent * 10) / 10;
  return `<img src="data:image/png;base64,${asset.png}" style="width:${w}px;height:${h}px;vertical-align:-${vShift}px;display:inline;margin:0 1px;" />`;
}

function formatLinkTargetTitle(href: string): string {
  if (href.startsWith("file://")) {
    try {
      return decodeURIComponent(href.slice("file://".length));
    } catch {
      return href.slice("file://".length);
    }
  }
  return href;
}

function renderInlineMarkdown(
  raw: string,
  mathAssets: Record<string, RenderedMath>,
): string {
  const tokens: string[] = [];
  const stash = (html: string): string => {
    const idx = tokens.push(html) - 1;
    return `\u0000TOK${idx}\u0000`;
  };

  // 1. Stash inline code first so math/bold/links inside backticks are never mangled,
  //    while allowing `**` or `[...]` OUTSIDE backticks to still wrap inline code cleanly!
  let text = raw.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    stash(
      `<code style="padding:1px 5px;border-radius:4px;background:rgba(255,255,255,0.09);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;">${escapeHtml(code)}</code>`,
    ),
  );

  // 2. Stash inline math `$ ... $`
  text = text.replace(
    /(?<!\\)\$(?!\$)([^\n$]+?)(?<!\\)\$/g,
    (full, expr: string) => {
      const clean = expr.trim();
      if (/^\d+(?:\.\d+)?$/.test(clean)) return full;
      const asset = mathAssets[mathKey(clean, false)];
      const html = asset
        ? renderMathImg(asset, false)
        : `<code style="padding:1px 4px;border-radius:4px;background:rgba(245,158,11,0.12);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;">${escapeHtml(clean)}</code>`;
      return stash(html);
    },
  );

  // 3. Stash Markdown links `[label](href)` and `[label](<href>)` (http, https, file, paseo, conversation, etc.)
  text = text.replace(
    /\[([^\]]+)\]\((?:<([^>\n]+)>|([^)\s]+))\)/g,
    (_m, label: string, angleHref: string | undefined, plainHref: string | undefined) => {
      const href = (angleHref ?? plainHref ?? "").trim();
      const labelHtml = escapeHtml(label).replace(
        /\u0000TOK(\d+)\u0000/g,
        (_t, i: string) => tokens[Number(i)] ?? "",
      );
      if (/^https?:\/\//i.test(href)) {
        return stash(
          `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer" title="${escapeHtml(href)}" style="color:#60a5fa;text-decoration:underline;text-underline-offset:2px;">${labelHtml}</a>`,
        );
      }
      const title = formatLinkTargetTitle(href);
      // Render local file:// / conversation:// / paseo:// references cleanly as compact badges with full path in tooltip
      return stash(
        `<span title="${escapeHtml(title)}" data-copy-path="${escapeHtml(title)}" style="color:#4ade80;text-decoration:underline;text-decoration-color:rgba(74,222,128,0.45);text-underline-offset:2px;cursor:pointer;">${labelHtml}</span>`,
      );
    },
  );

  // 4. Escape remaining HTML and apply bold / italic / <br>
  let s = escapeHtml(text);
  s = s.replace(/&lt;br\s*\/?&gt;/gi, "<br/>");
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");

  // 5. Restore stashed HTML tokens (iterate once more in case a bold wrapped a stashed token)
  for (let pass = 0; pass < 2; pass += 1) {
    s = s.replace(/\u0000TOK(\d+)\u0000/g, (_m, i: string) => tokens[Number(i)] ?? "");
  }
  return s;
}

export function renderRichMarkdown(
  md: string,
  mathAssets: Record<string, RenderedMath> = {},
): string {
  const segments = md.split(/(```[^\n]*\n[\s\S]*?```)/g);
  return segments
    .map((part) => {
      const fenceMatch = /^```([^\n]*)\n([\s\S]*?)```$/.exec(part);
      if (fenceMatch) {
        const body = fenceMatch[2];
        return `<pre style="margin:6px 0;padding:8px 10px;border-radius:8px;background:rgba(0,0,0,0.3);border:1px solid rgba(255,255,255,0.08);overflow-x:auto;font:11.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre;">${escapeHtml(body.replace(/\n$/, ""))}</pre>`;
      }

      const mathSplit = part.split(/(\$\$[\s\S]+?\$\$)/g);
      return mathSplit
        .map((chunk) => {
          const dispMatch = /^\$\$([\s\S]+?)\$\$$/.exec(chunk);
          if (dispMatch) {
            const expr = dispMatch[1].trim();
            const asset = mathAssets[mathKey(expr, true)];
            if (asset) return renderMathImg(asset, true);
            return `<pre style="margin:6px 0;padding:8px 10px;border-radius:8px;background:rgba(245,158,11,0.08);overflow-x:auto;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;text-align:center;">${escapeHtml(expr)}</pre>`;
          }

          const lines = chunk.split("\n");
          const out: string[] = [];
          for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i];
            const trimmed = line.trim();
            if (!trimmed) {
              out.push('<div style="height:6px;"></div>');
              continue;
            }
            const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
            if (hMatch) {
              const sz = hMatch[1].length === 1 ? "14.5px" : hMatch[1].length === 2 ? "13.5px" : "13px";
              out.push(
                `<div style="font-size:${sz};font-weight:700;margin:6px 0 3px;color:#f4f4f5;">${renderInlineMarkdown(hMatch[2], mathAssets)}</div>`,
              );
              continue;
            }
            if (/^[-*_]{3,}$/.test(trimmed)) {
              out.push('<div style="height:1px;background:rgba(255,255,255,0.1);margin:8px 0;"></div>');
              continue;
            }
            if (trimmed.startsWith("> ")) {
              out.push(
                `<div style="border-left:2.5px solid rgba(255,255,255,0.22);padding-left:8px;color:#a1a1aa;margin:3px 0;">${renderInlineMarkdown(trimmed.slice(2), mathAssets)}</div>`,
              );
              continue;
            }
            const ulMatch = /^\s*[-*•]\s+(.+)$/.exec(line);
            if (ulMatch) {
              out.push(
                `<div style="padding-left:14px;text-indent:-10px;margin:2px 0;">• ${renderInlineMarkdown(ulMatch[1], mathAssets)}</div>`,
              );
              continue;
            }
            const olMatch = /^\s*(\d+)\.\s+(.+)$/.exec(line);
            if (olMatch) {
              out.push(
                `<div style="padding-left:18px;text-indent:-14px;margin:2px 0;"><span style="color:#a1a1aa;">${olMatch[1]}.</span> ${renderInlineMarkdown(olMatch[2], mathAssets)}</div>`,
              );
              continue;
            }
            if (
              trimmed.startsWith("|") &&
              i + 1 < lines.length &&
              /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])
            ) {
              const parseRow = (r: string) =>
                r
                  .trim()
                  .replace(/^\||\|$/g, "")
                  .split("|")
                  .map((c) => c.trim());
              const headers = parseRow(line);
              i += 2;
              const bodyRows: string[][] = [];
              while (i < lines.length && lines[i].trim().startsWith("|")) {
                bodyRows.push(parseRow(lines[i]));
                i += 1;
              }
              i -= 1;
              const th = headers
                .map(
                  (h) =>
                    `<th style="text-align:left;padding:5px 7px;border-bottom:1px solid rgba(255,255,255,0.16);font-size:11.5px;color:#a1a1aa;">${renderInlineMarkdown(h, mathAssets)}</th>`,
                )
                .join("");
              const tb = bodyRows
                .map(
                  (r) =>
                    `<tr>${r
                      .map(
                        (c) =>
                          `<td style="padding:5px 7px;border-bottom:1px solid rgba(255,255,255,0.06);font-size:12px;vertical-align:top;">${renderInlineMarkdown(c, mathAssets)}</td>`,
                      )
                      .join("")}</tr>`,
                )
                .join("");
              out.push(
                `<div style="overflow-x:auto;margin:6px 0;"><table style="width:100%;border-collapse:collapse;"><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`,
              );
              continue;
            }
            out.push(`<div>${renderInlineMarkdown(line, mathAssets)}</div>`);
          }
          return out.join("");
        })
        .join("");
    })
    .join("");
}
