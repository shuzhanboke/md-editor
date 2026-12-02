// 纯前端 OCR：Tesseract.js（中文 + 英文），图片与扫描版 PDF → Markdown
// worker / wasm 核心 / 语言包全部随站点打包在 /ocr/，不依赖 CDN，离线也能用。
// 识别结果不只取纯文本：用词级 bbox 走 layout.js 的同一套版面重建规则，
// 尽量还原标题、段落、列表与表格，而不是把整页压成一行行流水文字。
import { createWorker, OEM } from "tesseract.js";
import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { ConvertError } from "./converter.js";
import { ocrLinesToBlocks, irToMarkdown, mode, median, splitColumns, normalizeText, stripRunningLines } from "./layout.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const LANGS = "chi_sim+eng";
const MAX_PAGES = 30; // 扫描件逐页识别很慢，超过上限给出明确提示

let workerPromise = null;

/** 懒加载并复用 worker（语言包只加载一次） */
async function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = createWorker(LANGS, OEM.LSTM_ONLY, {
      // 由 scripts/copy-ocr-assets.mjs 在 prebuild/predev 时写入 src/public/ocr
      workerPath: "/ocr/worker.min.js",
      corePath: "/ocr/core",
      langPath: "/ocr/lang",
      logger: (m) => {
        if (m.status === "recognizing text") onProgress?.(m.progress || 0);
      },
    }).catch((e) => {
      workerPromise = null; // 允许重试
      throw e;
    });
  }
  return workerPromise;
}

/** 递归收集行级结果（block → paragraph → line），Tesseract 已做好行分析 */function collectLines(blocks) {
  const lines = [];
  const pushLine = (line) => {
    if (!line || !line.bbox) return;
    const words = Array.isArray(line.words)
      ? line.words.filter((w) => w && w.text && w.text.trim() && w.bbox)
      : [];
    const text = normalizeText(line.text || words.map((w) => w.text).join(" "));
    if (!text) return;
    const { x0, y0, x1, y1 } = line.bbox;
    // 行框高度会被表格单元格的内边距撑大，判断字号要用词框高度，
    // 否则整张表都会被误判成标题（或把标题压成正文）。
    const wordH = words.length
      ? median(words.map((w) => Math.max(1, w.bbox.y1 - w.bbox.y0)))
      : Math.max(1, y1 - y0);
    lines.push({
      text,
      words,
      height: Math.max(1, y1 - y0),
      wordH,
      x0,
      x1,
      y: -(y0 + y1) / 2, // 转成「y 向上」，与 PDF 文本层坐标一致
    });
  };
  for (const b of blocks || []) {
    for (const p of b?.paragraphs || []) {
      for (const l of p?.lines || []) pushLine(l);
    }
  }
  return lines;
}

/** 行内词框 → 单元格文本（大间距即分列），供表格识别 */
function lineCells(line, bodySize) {
  if (!line.words || line.words.length < 2) return [];
  const items = line.words.map((w) => ({
    text: w.text,
    x: w.bbox.x0,
    w: Math.max(1, w.bbox.x1 - w.bbox.x0),
  }));
  return splitColumns(items, bodySize);
}

const OCR_TARGET_SIDE = 2000; // 识别前把短边不足的长图放大到约 2000px

/** 分辨率太低的图先放大，明显提升小字与表格的识别率 */
async function upscaleForOCR(blob) {
  try {
    if (typeof createImageBitmap !== "function" || typeof document === "undefined") return blob;
    const bmp = await createImageBitmap(blob);
    const maxSide = Math.max(bmp.width, bmp.height);
    if (maxSide >= OCR_TARGET_SIDE) {
      bmp.close?.();
      return blob;
    }
    const scale = Math.min(2.5, OCR_TARGET_SIDE / maxSide);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const out = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    canvas.width = canvas.height = 0;
    return out || blob;
  } catch {
    return blob; // 放大失败不影响主流程，按原图识别
  }
}

/** 渲染后的页面画布 → 缩放后的 JPEG data URI，用于把扫描页原图保留在结果里 */
function canvasToDataUrl(canvas, maxSide = 1400) {
  try {
    const scale = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
    let out = canvas;
    if (scale < 1) {
      out = document.createElement("canvas");
      out.width = Math.max(1, Math.round(canvas.width * scale));
      out.height = Math.max(1, Math.round(canvas.height * scale));
      const ctx = out.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(canvas, 0, 0, out.width, out.height);
    }
    return {
      src: out.toDataURL("image/jpeg", 0.82),
      width: out.width,
      height: out.height,
    };
  } catch {
    return null;
  }
}

/** 一页/一张图 → { lines, text }（lines 已按版面规则切好列） */
async function recognizePage(blob, onProgress) {
  let worker;
  try {
    worker = await getWorker(onProgress);
  } catch (e) {
    throw new ConvertError(
      `OCR 引擎加载失败：${e?.message || e}。请刷新页面后重试（OCR 资源位于 /ocr/）。`,
      "OCR_ENGINE_FAILED"
    );
  }

  // 小图先放大再识别：分辨率不足时 Tesseract 会把表格线当正文，
  // 单元格文字整片读成乱码（实测 1100px 宽的截图放大到 2000px 后才读得准）。
  const input = await upscaleForOCR(blob);

  let data;
  try {
    const res = await worker.recognize(input, {}, { text: true, blocks: true });
    data = res?.data || {};
  } catch (e) {
    throw new ConvertError(`图片识别失败：${e?.message || e}`, "OCR_FAILED");
  }

  const lines = collectLines(data.blocks);
  if (lines.length) {
    const bodySize = bodySizeOf(lines);
    for (const line of lines) line.cols = lineCells(line, bodySize);
  }
  return { lines, text: data.text || "" };
}

/** 正文字号：按行内词数加权取众数（表格单元格字数少，不会压倒正文段落） */
function bodySizeOf(lines) {
  const votes = [];
  for (const l of lines) {
    const h = Math.round(l.wordH || l.height);
    const n = Math.min(20, Math.max(1, (l.words || []).length));
    for (let k = 0; k < n; k++) votes.push(h);
  }
  return mode(votes) || 10;
}

/** 行数组 → Markdown；没有行结构时退回纯文本 */
function linesToMarkdown(lines, fallbackText) {
  if (lines.length) {
    const bodySize = bodySizeOf(lines);
    const md = irToMarkdown(ocrLinesToBlocks(lines, bodySize));
    if (md.trim()) return md.trim();
  }
  return tidyOCR(fallbackText);
}

/** 清理 OCR 文本：规整空白与中文排版、压缩空行 */
function tidyOCR(text) {
  return normalizeText(text)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 图片 Blob → Markdown */
export async function ocrImage(blob, onProgress) {
  if (!(blob instanceof Blob)) {
    throw new ConvertError("OCR 输入不是有效的图片数据", "OCR_BAD_INPUT");
  }
  const { lines, text } = await recognizePage(blob, onProgress);
  return linesToMarkdown(lines, text);
}

/**
 * 扫描版 PDF → Markdown（逐页渲染为画布再识别）
 * data: Uint8Array / number[] / ArrayBuffer
 */
export async function ocrPdf(data, onProgress) {
  let pdf;
  try {
    pdf = await pdfjsLib.getDocument({
      data,
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
    }).promise;
  } catch (e) {
    throw new ConvertError(`PDF 读取失败，无法 OCR：${e?.message || e}`, "PDF_READ_FAILED");
  }
  if (pdf.numPages > MAX_PAGES) {
    await pdf.destroy();
    throw new ConvertError(
      `扫描件共 ${pdf.numPages} 页，超过 OCR 上限 ${MAX_PAGES} 页。请先拆分成多个 PDF 再转换。`,
      "OCR_TOO_MANY_PAGES"
    );
  }
  const pagesLines = [];
  const pagesText = [];
  const pagesImages = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const base = page.getViewport({ scale: 1 });
      // 目标约 200 DPI，但限制画布最大边 3000px，避免超大页面爆内存
      const scale = Math.min(2.8, 3000 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      const { lines, text } = await recognizePage(blob, (p) =>
        onProgress?.((i - 1 + p) / pdf.numPages)
      );
      pagesLines.push(lines);
      pagesText.push(text);
      pagesImages.push(canvasToDataUrl(canvas));
      canvas.width = canvas.height = 0; // 释放内存
    }
  } finally {
    await pdf.destroy();
  }
  // 扫描件每页往往有相同的页眉/页脚，先跨页去重再生成 Markdown；
  // 所有页的块合并后一次性转 Markdown，跨页断开的表格才能接上。
  const cleaned = stripRunningLines(pagesLines);
  const blocks = [];
  cleaned.forEach((lines, i) => {
    if (lines.length) {
      const bodySize = bodySizeOf(lines);
      blocks.push(...ocrLinesToBlocks(lines, bodySize));
    } else {
      const text = tidyOCR(pagesText[i] || "");
      if (text) blocks.push({ type: "paragraph", text });
    }
    const img = pagesImages[i];
    if (img?.src) {
      blocks.push({
        type: "image",
        src: img.src,
        width: img.width,
        height: img.height,
        alt: `第 ${i + 1} 页原图`,
        page: i + 1,
      });
    }
  });
  return irToMarkdown(blocks).trim();
}

/** 是否是可 OCR 的图片格式 */
export function isOCRImage(filename) {
  return ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"].includes(
    String(filename || "").split(".").pop()?.toLowerCase()
  );
}
