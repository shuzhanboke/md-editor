// 统一转换入口：格式检测、错误分类、下载辅助
// 支持的中间目标格式：Markdown / PDF / Word / HTML

export const FORMATS = {
  markdown: { label: "Markdown", exts: ["md", "markdown", "mdown", "txt"], mime: "text/markdown" },
  pdf: { label: "PDF", exts: ["pdf"], mime: "application/pdf" },
  word: { label: "Word", exts: ["docx", "doc"], mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  html: { label: "HTML", exts: ["html", "htm"], mime: "text/html" },
  image: { label: "图片", exts: ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"], mime: "image/png" },
};

/** 带明确原因的转换异常 */
export class ConvertError extends Error {
  constructor(message, code = "CONVERT_FAILED") {
    super(message);
    this.name = "ConvertError";
    this.code = code;
  }
}

/** 取文件名后缀（小写，不含点） */
export function extOf(nameOrPath) {
  const name = String(nameOrPath || "").split(/[\\/]/).pop() || "";
  const m = name.match(/\.([a-zA-Z0-9]+)$/);
  return m ? m[1].toLowerCase() : "";
}

/** 根据文件名探测格式，未知返回 null */
export function detectFormat(nameOrPath) {
  const ext = extOf(nameOrPath);
  if (!ext) return null;
  for (const [key, info] of Object.entries(FORMATS)) {
    if (info.exts.includes(ext)) return key;
  }
  return null;
}

export function isSupported(nameOrPath) {
  return detectFormat(nameOrPath) !== null;
}

export function formatLabel(fmt) {
  if (fmt === "epub") return "EPUB"; // EPUB 只作导出目标，不在 FORMATS 里
  return FORMATS[fmt]?.label || fmt || "未知格式";
}

/** 目标格式对应的默认扩展名 */
export function targetExt(fmt) {
  if (fmt === "word") return "docx";
  if (fmt === "markdown") return "md";
  if (fmt === "html") return "html";
  if (fmt === "pdf") return "pdf";
  if (fmt === "epub") return "epub";
  return "txt";
}

/** 把后端返回的 number[] 或 ArrayBuffer 统一转为 Uint8Array */
export function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(data);
  if (data && typeof data === "object" && data.bytes) return new Uint8Array(data.bytes);
  throw new ConvertError("无法读取文件字节数据", "BAD_INPUT");
}

/** 下载 Blob */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 生成文本 Blob */
export function textBlob(text, mime = "text/markdown;charset=utf-8") {
  return new Blob([text], { type: mime });
}

/** 将任意异常转换为面向用户的中文提示 */
export function friendlyError(err) {
  if (err instanceof ConvertError) return err.message;
  const msg = err?.message || String(err || "未知错误");
  if (/password|encrypt/i.test(msg)) return "PDF 已加密或需要密码，暂不支持转换。";
  if (/Invalid PDF|pdf.*header|format error/i.test(msg)) return "PDF 文件损坏或格式不正确，无法解析。";
  if (/worker/i.test(msg)) return "PDF 解析引擎加载失败，请重新构建应用后重试。";
  if (/docx|zip|end of central directory/i.test(msg)) return "Word 文件损坏或不是有效的 .docx 格式。";
  return `转换失败：${msg}`;
}
