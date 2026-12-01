// PDF → 中间表示（IR）→ Markdown
// 处理思路：PDF 是"打印布局"而非流式文档，因此基于 pdfjs 的文本层 + 坐标/字号信息
// 重建段落、标题、列表、表格与代码块。扫描件（无文本层）无法在纯前端还原，明确报错。

import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { ConvertError, toUint8Array } from "./converter.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * PDF 字节 → 中间表示
 * @param {ArrayBuffer|Uint8Array|number[]} data
 * @param {(p:number)=>void} [onProgress] 0~1
 * @returns {Promise<Array<object>>} blocks
 */
export async function pdfToIR(data, onProgress) {
  let pdf;
  try {
    pdf = await pdfjsLib.getDocument({
      data: toUint8Array(data),
      useSystemFonts: true,
      isEvalSupported: false,
    }).promise;
  } catch (e) {
    const msg = String(e?.message || e);
    if (/password|encrypt/i.test(msg)) {
      throw new ConvertError("该 PDF 已加密或需要密码，暂不支持转换。", "PDF_ENCRYPTED");
    }
    throw new ConvertError(`PDF 打开失败：${msg}`, "PDF_OPEN_FAILED");
  }

  const allBlocks = [];
  let totalChars = 0;

  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const page = await pdf.getPage(pageNo);
    const content = await page.getTextContent();
    const items = (content.items || []).filter(
      (it) => it && typeof it.str === "string" && it.str.trim()
    );

    if (items.length === 0) continue;
    totalChars += items.reduce((n, it) => n + it.str.length, 0);

    const entries = items.map((it) => ({
      text: it.str,
      x: it.transform?.[4] ?? 0,
      y: it.transform?.[5] ?? 0,
      w: it.width ?? 0,
      h: it.height ?? Math.abs(it.transform?.[3] ?? 10),
      font: it.fontName || "",
    }));

    const bodySize = median(entries.map((e) => e.h)) || 10;
    const lines = groupLines(entries, bodySize);
    const classified = lines.map((line) => classifyLine(line, bodySize));
    allBlocks.push(...mergeBlocks(classified, bodySize));

    onProgress?.(pageNo / pdf.numPages);
  }

  if (totalChars === 0) {
    throw new ConvertError(
      "该 PDF 没有可提取的文本层（可能是扫描件或纯图片），当前版本不支持 OCR，无法转换。",
      "NO_TEXT_LAYER"
    );
  }

  return allBlocks;
}

/** 按 y 坐标聚类成行（PDF 坐标原点在左下，y 越大越靠上） */
function groupLines(entries, bodySize) {
  const sorted = [...entries].sort((a, b) => b.y - a.y || a.x - b.x);
  const tol = Math.max(2, bodySize * 0.45);
  const rows = [];
  let cur = [];
  let curY = null;

  for (const e of sorted) {
    if (curY === null || Math.abs(e.y - curY) <= tol) {
      cur.push(e);
      curY = curY === null ? e.y : (curY + e.y) / 2;
    } else {
      if (cur.length) rows.push(cur);
      cur = [e];
      curY = e.y;
    }
  }
  if (cur.length) rows.push(cur);

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    return { text: mergeText(row, bodySize), cols: splitColumns(row, bodySize), height: row[0].h, font: row[0].font };
  });
}

/** 合并同一行的文本片段：中文之间不加空格，英文/数字按间距补空格 */
function mergeText(items, bodySize) {
  let out = "";
  let prev = null;
  for (const it of items) {
    if (prev) {
      const gap = it.x - (prev.x + prev.w);
      const cjk = /[\u4e00-\u9fff]/.test(prev.text.slice(-1)) || /[\u4e00-\u9fff]/.test(it.text[0]);
      if (gap > bodySize * (cjk ? 0.75 : 0.3)) out += " ";
    }
    out += it.text;
    prev = it;
  }
  return out
    .replace(/[\t ]+/g, " ")
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, "$1$2")
    .trim();
}

/** 按较大的水平间距拆列，用于表格启发式识别 */
function splitColumns(items, bodySize) {
  const cols = [];
  let cur = [items[0]];
  for (let i = 1; i < items.length; i++) {
    const last = cur[cur.length - 1];
    const gap = items[i].x - (last.x + last.w);
    if (gap > bodySize * 1.6) {
      cols.push(cur);
      cur = [items[i]];
    } else {
      cur.push(items[i]);
    }
  }
  cols.push(cur);
  return cols.map((c) => mergeText(c, bodySize));
}

/** 单行分类 */
function classifyLine(line, bodySize) {
  const text = line.text;
  if (!text) return { type: "blank" };
  const mono = /mono|courier|consolas|fixedsys/i.test(line.font);

  if (mono && text.length >= 2) return { type: "code-line", text };

  const listMatch = text.match(/^\s*([•●▪◦·□]|\d+[.)、]|[a-zA-Z][.)]|-)\s+(.+)$/);
  if (listMatch) {
    return { type: "list", ordered: /^\d/.test(listMatch[1]), text: listMatch[2].trim() };
  }

  if (/^\s*>\s?/.test(text)) {
    return { type: "quote", text: text.replace(/^\s*>\s?/, "") };
  }

  // 字号显著大于正文 → 标题；长度限制避免把放大正文误判为标题
  if (line.height > bodySize * 1.22 && text.length <= 80) {
    const ratio = line.height / bodySize;
    const level = ratio >= 2 ? 1 : ratio >= 1.6 ? 2 : ratio >= 1.38 ? 3 : 4;
    return { type: "heading", level, text };
  }

  return { type: "text", text, cols: line.cols };
}

/** 合并连续同类行为块；连续多列文本识别为表格 */
function mergeBlocks(lines, bodySize) {
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const cur = lines[i];

    if (cur.type === "blank") { i++; continue; }

    if (cur.type === "heading") {
      blocks.push({ type: "heading", level: cur.level, text: cur.text });
      i++;
      continue;
    }

    if (cur.type === "list") {
      const items = [];
      let ordered = cur.ordered;
      while (i < lines.length && lines[i].type === "list" && lines[i].ordered === ordered) {
        items.push(lines[i].text);
        i++;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    if (cur.type === "code-line") {
      const buf = [];
      while (i < lines.length && lines[i].type === "code-line") {
        buf.push(lines[i].text);
        i++;
      }
      blocks.push({ type: "code", text: buf.join("\n") });
      continue;
    }

    if (cur.type === "quote") {
      const buf = [];
      while (i < lines.length && lines[i].type === "quote") {
        buf.push(lines[i].text);
        i++;
      }
      blocks.push({ type: "quote", text: buf.join("\n") });
      continue;
    }

    // text：先看是否能组成表格（连续 ≥2 行、列数一致且 ≥2 列）
    const tableRows = [];
    let j = i;
    while (j < lines.length && lines[j].type === "text" && lines[j].cols?.length >= 2) {
      tableRows.push(lines[j].cols);
      j++;
    }
    if (tableRows.length >= 2 && tableRows.every((r) => r.length === tableRows[0].length)) {
      blocks.push({ type: "table", rows: tableRows });
      i = j;
      continue;
    }

    // 普通段落：合并连续文本行
    const buf = [];
    while (i < lines.length && lines[i].type === "text") {
      buf.push(lines[i].text);
      i++;
    }
    blocks.push({ type: "paragraph", text: joinParagraph(buf) });
  }

  return blocks;
}

function joinParagraph(lines) {
  let out = "";
  for (const line of lines) {
    if (!out) { out = line; continue; }
    const prev = out.slice(-1);
    const next = line[0];
    const cjk = /[\u4e00-\u9fff]/.test(prev) || /[\u4e00-\u9fff]/.test(next);
    out += cjk ? line : " " + line;
  }
  return out.trim();
}

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** IR → Markdown */
export function irToMarkdown(blocks) {
  const out = [];
  for (const b of blocks) {
    switch (b.type) {
      case "heading":
        out.push(`${"#".repeat(Math.min(6, b.level))} ${b.text}`);
        break;
      case "paragraph":
        if (b.text) out.push(b.text);
        break;
      case "list":
        out.push(b.items.map((t, i) => `${b.ordered ? `${i + 1}.` : "-"} ${t}`).join("\n"));
        break;
      case "code":
        out.push("```\n" + b.text + "\n```");
        break;
      case "quote":
        out.push(b.text.split("\n").map((l) => "> " + l).join("\n"));
        break;
      case "table": {
        const rows = b.rows;
        if (!rows.length) break;
        const header = `| ${rows[0].map(escapeCell).join(" | ")} |`;
        const sep = `| ${rows[0].map(() => "---").join(" | ")} |`;
        const body = rows.slice(1).map((r) => `| ${r.map(escapeCell).join(" | ")} |`);
        out.push([header, sep, ...body].join("\n"));
        break;
      }
      default:
        break;
    }
  }
  return out.join("\n\n").replace(/\n{4,}/g, "\n\n\n").trim() + "\n";
}

function escapeCell(s) {
  return String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** 便捷入口：PDF 字节 → Markdown */
export async function pdfToMarkdown(data, onProgress) {
  const ir = await pdfToIR(data, onProgress);
  return irToMarkdown(ir);
}
