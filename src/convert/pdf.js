// PDF → 中间表示（IR）→ Markdown
// 处理思路：PDF 是"打印布局"而非流式文档，因此基于 pdfjs 的文本层 + 坐标/字号信息
// 重建段落、标题、列表、表格与代码块。版面重建规则与 OCR 共用 layout.js。
// 扫描件（无文本层）由上层回退到 OCR。

import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { ConvertError, toUint8Array } from "./converter.js";
import { groupLines, linesToBlocks, stripRunningLines, mode, irToMarkdown } from "./layout.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export { irToMarkdown };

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

  // 先按页收集行，等全部页读完再统一去掉跨页重复的页眉页脚，
  // 否则每页的页眉都会变成正文里的一行重复文字。
  const pagesLines = [];
  let totalChars = 0;

  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const page = await pdf.getPage(pageNo);
    const content = await page.getTextContent();
    const items = (content.items || []).filter(
      (it) => it && typeof it.str === "string" && it.str.trim()
    );

    if (items.length === 0) {
      pagesLines.push([]);
      onProgress?.(pageNo / pdf.numPages);
      continue;
    }
    totalChars += items.reduce((n, it) => n + it.str.length, 0);

    const entries = items.map((it) => ({
      text: it.str,
      x: it.transform?.[4] ?? 0,
      y: it.transform?.[5] ?? 0,
      w: it.width ?? 0,
      h: it.height ?? Math.abs(it.transform?.[3] ?? 10),
      font: it.fontName || "",
    }));

    const bodySize = mode(entries.map((e) => e.h)) || 10;
    pagesLines.push(groupLines(entries, bodySize));
    onProgress?.(pageNo / pdf.numPages);
  }

  if (totalChars === 0) {
    throw new ConvertError(
      "该 PDF 没有可提取的文本层（可能是扫描件或纯图片），需要走 OCR 识别。",
      "NO_TEXT_LAYER"
    );
  }

  const cleaned = stripRunningLines(pagesLines);
  const blocks = [];
  for (const lines of cleaned) {
    if (!lines.length) continue;
    blocks.push(...linesToBlocks(lines, mode(lines.map((l) => l.height)) || 10));
  }
  return blocks;
}

/** 便捷入口：PDF 字节 → Markdown */
export async function pdfToMarkdown(data, onProgress) {
  const ir = await pdfToIR(data, onProgress);
  return irToMarkdown(ir);
}
