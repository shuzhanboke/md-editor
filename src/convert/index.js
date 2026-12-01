// 转换模块统一出口
// 调度原则：所有"导入"方向统一产出 Markdown，由编辑器接管后续编辑/导出。

import { detectFormat, extOf, isSupported, ConvertError, toUint8Array } from "./converter.js";
import { pdfToMarkdown } from "./pdf.js";
import { docxToMarkdown, markdownToDocx, irToDocx } from "./word.js";
import { htmlToMarkdown } from "./html.js";
import { ocrImage, ocrPdf } from "./ocr.js";

export {
  detectFormat, extOf, isSupported, ConvertError, formatLabel, targetExt,
  downloadBlob, textBlob, friendlyError, toUint8Array,
} from "./converter.js";
export { pdfToMarkdown, pdfToIR, irToMarkdown } from "./pdf.js";
export { markdownToDocx, htmlToDocx, irToDocx, docxToMarkdown } from "./word.js";
export { htmlToMarkdown } from "./html.js";
export { ocrImage, ocrPdf } from "./ocr.js";

/** 任意支持的文件字节 → Markdown 文本 */
export async function fileToMarkdown(data, filename, onProgress) {
  const fmt = detectFormat(filename);
  if (!fmt) {
    const ext = extOf(filename);
    throw new ConvertError(
      `暂不支持的文件格式${ext ? `「.${ext}」` : ""}。可导入：Markdown、PDF（含扫描件 OCR）、Word(.docx)、HTML、图片(OCR)。`,
      "UNSUPPORTED_FORMAT"
    );
  }
  const u8 = toUint8Array(data);
  switch (fmt) {
    case "markdown":
      return new TextDecoder("utf-8").decode(u8);
    case "pdf":
      // 有文本层走坐标解析；扫描件（无文本层）自动回退到 OCR。
      // pdfjs 会 detach 传入的 ArrayBuffer，因此两条路径各传一份独立副本。
      try {
        return await pdfToMarkdown(new Uint8Array(u8), onProgress);
      } catch (e) {
        if (e?.code !== "NO_TEXT_LAYER") throw e;
        onProgress?.(0);
        return await ocrPdf(new Uint8Array(u8), onProgress);
      }
    case "word":
      return docxToMarkdown(u8);
    case "html":
      return htmlToMarkdown(new TextDecoder("utf-8").decode(u8));
    case "image": {
      const ext = extOf(filename);
      const mime = { jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", bmp: "image/bmp", gif: "image/gif", tif: "image/tiff", tiff: "image/tiff" }[ext] || "image/png";
      onProgress?.(0);
      return await ocrImage(new Blob([u8], { type: mime }), onProgress);
    }
    default:
      throw new ConvertError(`尚未实现该格式的导入：${fmt}`, "UNSUPPORTED_FORMAT");
  }
}

/** 判断某个转换方向是否受支持 */
export function canConvert(from, to) {
  if (from === "markdown") return ["word", "pdf", "html", "epub", "markdown"].includes(to);
  if (from === "pdf") return ["markdown", "word"].includes(to);
  if (from === "image") return ["markdown", "word", "pdf", "html", "epub"].includes(to);
  if (from === "word") return ["markdown"].includes(to);
  if (from === "html") return ["markdown"].includes(to);
  return false;
}
