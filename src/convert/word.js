// Word 互转：
//  - Markdown / HTML / PDF-IR → 真正的 .docx（docx 库）
//  - .docx → Markdown（mammoth 解析 + turndown 转换）
// 限制：Word 中的页眉页脚、批注、域代码、复杂合并单元格不保证还原；见 README。

import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType,
  Table, TableRow, TableCell, WidthType, ShadingType, LevelFormat, BorderStyle, ImageRun,
} from "docx";
import mammoth from "mammoth/mammoth.browser.js";
import TurndownService from "turndown";
import { parseMarkdown, escapeHtml } from "../markdown.js";
import { ConvertError, toUint8Array } from "./converter.js";

const FONT = "Microsoft YaHei";
const CODE_FONT = "Consolas";
const SIZE = 21; // half-points => 10.5pt

function headingLevel(n) {
  return [
    HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6,
  ][Math.max(0, Math.min(5, n - 1))];
}

function textParagraph(text, opts = {}) {
  return new Paragraph({
    text: String(text || ""),
    heading: opts.heading,
    alignment: opts.alignment,
    indent: opts.indent,
    border: opts.border,
    spacing: opts.spacing || { after: 120 },
  });
}

function codeParagraphs(text) {
  return String(text || "").split("\n").map(
    (line) => new Paragraph({
      children: [new TextRun({ text: line, font: CODE_FONT, size: 18 })],
      shading: { fill: "F5F5F5", type: ShadingType.CLEAR },
      spacing: { after: 0 },
    })
  );
}

/** data URI → 原始字节 */
function dataUriBytes(block) {
  const m = String(block?.src || "").match(/^data:image\/[^;]+;base64,(.*)$/s);
  if (!m || !m[1]) return null;
  try {
    const bin = atob(m[1]);
    const data = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
    return data;
  } catch {
    return null;
  }
}

/** data URI → { data, width, height }，供 PDF 内嵌图片直接写入 docx */
function dataUriToImage(block) {
  const data = dataUriBytes(block);
  if (!data) return null;
  const scale = Math.min(1, 500 / Math.max(1, block.width || 500));
  return {
    data,
    width: Math.max(1, Math.round((block.width || 500) * scale)),
    height: Math.max(1, Math.round((block.height || 300) * scale)),
  };
}

/** 构建 .docx Blob；sectionProperties 用于版式保真模式的整页设置 */
async function pack(children, sectionProperties) {
  const doc = new Document({
    creator: "MD 编辑器",
    title: "转换文档",
    styles: { default: { document: { run: { font: FONT, size: SIZE } } } },
    numbering: {
      config: [{
        reference: "md-ordered",
        levels: [{
          level: 0,
          format: LevelFormat.DECIMAL,
          text: "%1.",
          alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 360, hanging: 240 } } },
        }],
      }],
    },
    sections: [{
      properties: sectionProperties || {
        page: { margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } },
      },
      children: children.length ? children : [textParagraph("")],
    }],
  });
  try {
    return await Packer.toBlob(doc);
  } catch (e) {
    throw new ConvertError(`生成 Word 文件失败：${e.message}`, "DOCX_PACK_FAILED");
  }
}

/** 内联节点 → TextRun[] */
function inlineRuns(node, style = {}, imageMap = null) {
  const runs = [];
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      const t = child.textContent;
      if (!t) return;
      runs.push(new TextRun({
        text: t,
        font: style.code ? CODE_FONT : FONT,
        size: style.code ? 19 : SIZE,
        bold: style.bold || undefined,
        italics: style.italic || undefined,
        strike: style.strike || undefined,
        underline: style.underline ? {} : undefined,
        color: style.link ? "0563C1" : undefined,
        shading: style.code ? { fill: "F2F2F2", type: ShadingType.CLEAR } : undefined,
      }));
      return;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return;
    const tag = child.tagName.toLowerCase();
    if (tag === "br") { runs.push(new TextRun({ break: 1 })); return; }
    if (tag === "img") {
      const src = child.getAttribute("src") || "";
      const info = imageMap?.get(src);
      if (info?.data) {
        runs.push(new ImageRun({
          data: info.data,
          transformation: { width: info.width, height: info.height },
        }));
      } else {
        runs.push(new TextRun({ text: `[图片: ${child.getAttribute("alt") || "无描述"}]`, color: "888888", size: 18 }));
      }
      return;
    }
    const nested = { ...style };
    if (tag === "strong" || tag === "b") nested.bold = true;
    if (tag === "em" || tag === "i") nested.italic = true;
    if (tag === "s" || tag === "del" || tag === "strike") nested.strike = true;
    if (tag === "code") nested.code = true;
    if (tag === "a") { nested.underline = true; nested.link = true; }
    runs.push(...inlineRuns(child, nested, imageMap));
  });
  return runs;
}

function tableToDocx(tableEl, imageMap = null) {
  const trs = Array.from(tableEl.querySelectorAll("tr"));
  if (!trs.length) return [];
  const rows = trs.map((tr, ri) => new TableRow({
    tableHeader: ri === 0,
    children: Array.from(tr.children).map((cell) => new TableCell({
      children: [new Paragraph({ children: inlineRuns(cell, {}, imageMap) })],
      shading: ri === 0 ? { fill: "F2F2F2", type: ShadingType.CLEAR } : undefined,
    })),
  }));
  return [new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows })];
}

/** 把已渲染的 HTML 容器转换为 docx 段落 */
export function htmlToDocxChildren(root, imageMap = null) {
  const children = [];
  Array.from(root.children || []).forEach((node) => {
    const tag = node.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      children.push(textParagraph(node.textContent.trim(), { heading: headingLevel(+tag[1]), spacing: { before: 240, after: 120 } }));
    } else if (tag === "p") {
      children.push(new Paragraph({ children: inlineRuns(node, {}, imageMap), spacing: { after: 120 } }));
    } else if (tag === "ul" || tag === "ol") {
      Array.from(node.children).filter((li) => li.tagName.toLowerCase() === "li").forEach((li) => {
        children.push(new Paragraph({
          children: inlineRuns(li, {}, imageMap),
          bullet: tag === "ul" ? { level: 0 } : undefined,
          numbering: tag === "ol" ? { reference: "md-ordered", level: 0 } : undefined,
          spacing: { after: 60 },
        }));
      });
    } else if (tag === "blockquote") {
      Array.from(node.querySelectorAll("p")).forEach((p) => {
        children.push(textParagraph(p.textContent.trim(), {
          indent: { left: 360 },
          border: { left: { style: BorderStyle.SINGLE, size: 12, color: "CCCCCC", space: 8 } },
          spacing: { after: 80 },
        }));
      });
    } else if (tag === "pre") {
      children.push(...codeParagraphs(node.textContent));
    } else if (tag === "table") {
      children.push(...tableToDocx(node, imageMap));
    } else if (tag === "hr") {
      children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "DDDDDD" } }, spacing: { after: 120 } }));
    } else if (node.classList?.contains("mermaid-container")) {
      children.push(...codeParagraphs(`[Mermaid 图表]\n${node.getAttribute("data-mermaid") || node.textContent}`));
    } else if (node.classList?.contains("math-block")) {
      children.push(...codeParagraphs(`[数学公式]\n${node.getAttribute("data-math") || node.textContent}`));
    } else if (node.children.length) {
      children.push(...htmlToDocxChildren(node, imageMap));
    } else if (node.textContent.trim()) {
      children.push(new Paragraph({ children: inlineRuns(node, {}, imageMap) }));
    }
  });
  return children;
}

/** HTML 字符串 → .docx Blob */
export async function htmlToDocx(html, imageMap = null) {
  const el = document.createElement("div");
  el.innerHTML = html;
  return pack(htmlToDocxChildren(el, imageMap));
}

/** Markdown → .docx Blob（复用编辑器渲染管线，保留数学/图表占位与内联格式） */
export async function markdownToDocx(md, imageMap = null) {
  return htmlToDocx(parseMarkdown(md), imageMap);
}

/** PDF 中间表示 → .docx Blob */
export async function irToDocx(blocks) {
  const children = [];
  for (const b of blocks) {
    switch (b.type) {
      case "heading":
        children.push(textParagraph(b.text, { heading: headingLevel(b.level), spacing: { before: 240, after: 120 } }));
        break;
      case "paragraph":
        children.push(textParagraph(b.text));
        break;
      case "list":
        b.items.forEach((t) => children.push(new Paragraph({
          text: t,
          bullet: b.ordered ? undefined : { level: 0 },
          numbering: b.ordered ? { reference: "md-ordered", level: 0 } : undefined,
          spacing: { after: 60 },
        })));
        break;
      case "code":
        children.push(...codeParagraphs(b.text));
        break;
      case "quote":
        children.push(textParagraph(b.text, {
          indent: { left: 360 },
          border: { left: { style: BorderStyle.SINGLE, size: 12, color: "CCCCCC", space: 8 } },
        }));
        break;
      case "image": {
        const img = dataUriToImage(b);
        if (img) {
          children.push(new Paragraph({
            children: [new ImageRun({
              data: img.data,
              transformation: { width: img.width, height: img.height },
            })],
            spacing: { after: 120 },
          }));
        } else {
          children.push(textParagraph(`[图片: ${b.alt || "图片"}]`));
        }
        break;
      }
      case "table": {
        const rows = b.rows.map((r, ri) => new TableRow({
          tableHeader: ri === 0,
          children: r.map((c) => new TableCell({
            children: [textParagraph(c, { spacing: { after: 0 } })],
            shading: ri === 0 ? { fill: "F2F2F2", type: ShadingType.CLEAR } : undefined,
          })),
        }));
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows }));
        break;
      }
      default:
        break;
    }
  }
  return pack(children);
}

/**
 * 版式保真：PDF 每页图片 → .docx Blob。
 *
 * 每页图片独占一页并居中缩放，视觉上尽量还原原 PDF。
 * 注意：输出为图片，文字不可编辑/搜索；这是"格式优先"的取舍。
 */
export async function pageImagesToDocx(pages) {
  if (!Array.isArray(pages) || !pages.length) {
    throw new ConvertError("没有可写入的页面图片。", "NO_PAGE_IMAGES");
  }

  // A4 纸张（twips），四周留 0.2 英寸白边；docx 的 transformation 单位为 96 DPI 像素
  const pageWidth = 11906;
  const pageHeight = 16838;
  const margin = 288;
  const maxWidthPx = ((pageWidth - margin * 2) / 1440) * 96;
  const maxHeightPx = ((pageHeight - margin * 2) / 1440) * 96;

  const children = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const data = dataUriBytes(page);
    if (!data) continue;
    const scale = Math.min(
      maxWidthPx / Math.max(1, page.width || maxWidthPx),
      maxHeightPx / Math.max(1, page.height || maxHeightPx)
    );
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER,
      pageBreakBefore: i > 0,
      spacing: { before: 0, after: 0, line: 1 },
      children: [new ImageRun({
        data,
        transformation: {
          width: Math.max(1, Math.round((page.width || maxWidthPx) * scale)),
          height: Math.max(1, Math.round((page.height || maxHeightPx) * scale)),
        },
      })],
    }));
  }

  return pack(children, {
    page: {
      size: { width: pageWidth, height: pageHeight },
      margin: { top: margin, right: margin, bottom: margin, left: margin },
    },
  });
}

/** .docx → Markdown */
export async function docxToMarkdown(data) {
  let html;
  try {
    const u8 = toUint8Array(data);
    const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    const result = await mammoth.convertToHtml({ arrayBuffer: ab });
    html = result.value || "";
  } catch (e) {
    throw new ConvertError(`Word 文件解析失败：${e.message}。请确认文件为 .docx 格式（旧版 .doc 不支持）。`, "DOCX_PARSE_FAILED");
  }

  const td = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "*" });
  // GFM 表格
  td.addRule("gfmTable", {
    filter: "table",
    replacement(_content, node) {
      const rows = Array.from(node.querySelectorAll("tr")).map((tr) =>
        Array.from(tr.children).map((c) => c.textContent.replace(/\|/g, "\\|").trim())
      );
      if (!rows.length) return "";
      const head = `| ${rows[0].join(" | ")} |`;
      const sep = `| ${rows[0].map(() => "---").join(" | ")} |`;
      const body = rows.slice(1).map((r) => `| ${r.join(" | ")} |`);
      return `\n\n${[head, sep, ...body].join("\n")}\n\n`;
    },
  });
  td.addRule("strike", {
    filter: ["del", "s", "strike"],
    replacement: (content) => `~~${content}~~`,
  });

  try {
    return td.turndown(html) + "\n";
  } catch (e) {
    throw new ConvertError(`Word 内容转换为 Markdown 失败：${e.message}`, "DOCX_TO_MD_FAILED");
  }
}
