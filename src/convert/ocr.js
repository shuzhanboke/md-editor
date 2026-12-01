// 纯前端 OCR：Tesseract.js（中文 + 英文），图片与扫描版 PDF → Markdown
// worker / wasm 核心 / 语言包全部随站点打包在 /ocr/，不依赖 CDN，离线也能用。
import { createWorker, OEM } from "tesseract.js";
import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { ConvertError } from "./converter.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const LANGS = "chi_sim+eng";
const MAX_PAGES = 30; // 扫描件逐页识别很慢，超过上限给出明确提示

let workerPromise = null;

/** 懒加载并复用 worker（语言包只下载一次） */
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

/** 清理 OCR 文本：去掉行尾空白、压缩空行、合并汉字之间的多余空格 */
function tidyOCR(text) {
  return String(text || "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/([\u4e00-\u9fa5]) +(?=[\u4e00-\u9fa5])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 图片 Blob → 识别文本 */
export async function ocrImage(blob, onProgress) {
  if (!(blob instanceof Blob)) {
    throw new ConvertError("OCR 输入不是有效的图片数据", "OCR_BAD_INPUT");
  }
  let worker;
  try {
    worker = await getWorker(onProgress);
  } catch (e) {
    throw new ConvertError(
      `OCR 引擎加载失败：${e?.message || e}。请刷新页面后重试（OCR 资源位于 /ocr/）。`,
      "OCR_ENGINE_FAILED"
    );
  }
  try {
    const { data } = await worker.recognize(blob);
    return tidyOCR(data?.text);
  } catch (e) {
    throw new ConvertError(`图片识别失败：${e?.message || e}`, "OCR_FAILED");
  }
}

/**
 * 扫描版 PDF → 识别文本（逐页渲染为画布再识别）
 * data: Uint8Array / number[] / ArrayBuffer
 */
export async function ocrPdf(data, onProgress) {
  let pdf;
  try {
    pdf = await pdfjsLib.getDocument({ data }).promise;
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
  const pages = [];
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
      const text = await ocrImage(blob, (p) => onProgress?.((i - 1 + p) / pdf.numPages));
      pages.push(text);
      canvas.width = canvas.height = 0; // 释放内存
    }
  } finally {
    await pdf.destroy();
  }
  return pages.filter(Boolean).join("\n\n");
}

/** 是否是可 OCR 的图片格式 */
export function isOCRImage(filename) {
  return ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"].includes(
    String(filename || "").split(".").pop()?.toLowerCase()
  );
}
