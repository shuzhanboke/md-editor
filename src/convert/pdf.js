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

const MAX_IMAGE_SIDE = 1400; // 嵌入文档的位图最大边，避免 Word/Markdown 体积爆炸

/** pdfjs 图像对象 → 缩放后的 JPEG data URI（浏览器/Tauri WebView 内执行） */
function imageObjectToDataUrl(obj) {
  if ((!obj?.data && !obj?.bitmap) || !obj.width || !obj.height || typeof document === "undefined") return null;
  try {
    const w = obj.width;
    const h = obj.height;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (obj.bitmap) {
      // 浏览器版 pdfjs 优先用 ImageBitmap，此时 data 为 null
      ctx.drawImage(obj.bitmap, 0, 0);
    } else if (obj.kind === 2) {
      // RGB_24BPP（Node / 旧版）
      const src = obj.data;
      const img = ctx.createImageData(w, h);
      for (let i = 0, p = 0; i < src.length; i += 3, p += 4) {
        img.data[p] = src[i];
        img.data[p + 1] = src[i + 1];
        img.data[p + 2] = src[i + 2];
        img.data[p + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
    } else if (obj.kind === 3) {
      // RGBA_32BPP（Node / 旧版）
      const img = ctx.createImageData(w, h);
      img.data.set(obj.data.subarray(0, w * h * 4));
      ctx.putImageData(img, 0, 0);
    } else {
      return null;
    }

    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w, h));
    if (scale < 1) {
      const small = document.createElement("canvas");
      small.width = Math.max(1, Math.round(w * scale));
      small.height = Math.max(1, Math.round(h * scale));
      const sctx = small.getContext("2d");
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = "high";
      sctx.drawImage(canvas, 0, 0, small.width, small.height);
      return {
        src: small.toDataURL("image/jpeg", 0.82),
        width: small.width,
        height: small.height,
      };
    }
    return { src: canvas.toDataURL("image/jpeg", 0.82), width: w, height: h };
  } catch {
    return null;
  }
}

/**
 * 提取一页里真正有视觉意义的图片。
 * 版式 PDF 常把色块、细线、图标拆成成千上万个 image 绘制指令
 * （这份指南 154 页共有约 35000 次绘制），必须按显示尺寸过滤并全局去重，
 * 否则转换会生成数万张无意义图片，文件体积和耗时都会失控。
 */
async function extractPageImages(page, pageNo, seenNames) {
  const blocks = [];
  const pageSeen = new Set();
  try {
    const ops = await page.getOperatorList();
    // 浏览器版 pdfjs-dist 不保证导出 OPS 枚举，直接使用稳定的操作符编号
    const save = 10;
    const restore = 11;
    const transform = 12;
    const paintImageXObject = 85;
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === save) {
        stack.push([...ctm]);
      } else if (fn === restore) {
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === transform) {
        ctm = args;
      } else if (fn !== paintImageXObject) {
        continue;
      } else {
        const name = args?.[0];
        const dispW = Math.abs(ctm?.[0] || 0);
        const dispH = Math.abs(ctm?.[3] || 0);
        // 过滤装饰性细线/色块；只保留至少 40×30pt 的位图
        if (!name || dispW < 40 || dispH < 30 || dispW * dispH < 1500) continue;
        if (pageSeen.has(name) || seenNames.has(name)) continue;
        try {
          const obj = await page.objs.get(name);
          const encoded = imageObjectToDataUrl(obj);
          if (!encoded) continue;
          pageSeen.add(name);
          seenNames.add(name);
          blocks.push({
            type: "image",
            src: encoded.src,
            width: encoded.width,
            height: encoded.height,
            alt: `第 ${pageNo} 页图片 ${blocks.length + 1}`,
            page: pageNo,
          });
        } catch {
          // 单张图片失败不影响文本转换
        }
      }
    }
  } catch {
    // 某些 PDF 不允许读取操作符列表，忽略图片即可
  }
  return blocks;
}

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
      // CJK / 韩文字体若没有 CMap，会把「怀孕与育婴」读成「߈孕与育ႉ」这类错字
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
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
  const pagesImages = [];
  const seenImageNames = new Set();
  let totalChars = 0;

  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const page = await pdf.getPage(pageNo);
    const content = await page.getTextContent();
    const items = (content.items || []).filter(
      (it) => it && typeof it.str === "string" && it.str.trim()
    );

    pagesImages.push(await extractPageImages(page, pageNo, seenImageNames));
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
  cleaned.forEach((lines, pageIndex) => {
    if (lines.length) {
      blocks.push(...linesToBlocks(lines, mode(lines.map((l) => l.height)) || 10));
    }
    // 图片按页追加在该页文字之后，保证转换结果里不再丢失视觉内容
    for (const img of pagesImages[pageIndex] || []) blocks.push(img);
  });
  return blocks;
}

/** 便捷入口：PDF 字节 → Markdown */
export async function pdfToMarkdown(data, onProgress) {
  const ir = await pdfToIR(data, onProgress);
  return irToMarkdown(ir);
}

/**
 * 版式保真渲染：PDF 字节 → 每页图片 data URI。
 *
 * 与 pdfToIR 的区别：这里完全不解析文本层，而是用 pdfjs 的渲染器逐页绘制。
 * 因此排版、字体、颜色、装饰图形、二维码等视觉元素都能 1:1 保留，
 * 代价是输出为整页图片，文字不可编辑。适用于设计型 PDF / 扫描件 /
 * 以及任何"看起来必须和原件一致"的场景。
 */
export async function pdfToPageImages(data, onProgress) {
  let pdf;
  try {
    pdf = await pdfjsLib.getDocument({
      data: toUint8Array(data),
      useSystemFonts: true,
      isEvalSupported: false,
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
    }).promise;
  } catch (e) {
    const msg = String(e?.message || e);
    if (/password|encrypt/i.test(msg)) {
      throw new ConvertError("该 PDF 已加密或需要密码，暂不支持转换。", "PDF_ENCRYPTED");
    }
    throw new ConvertError(`PDF 打开失败：${msg}`, "PDF_OPEN_FAILED");
  }

  // 大文件适当降低分辨率，避免 154 页文档生成上百 MB 的 Word
  const scale = pdf.numPages > 40 ? 1.6 : 2;
  const pages = [];
  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const page = await pdf.getPage(pageNo);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext("2d", { alpha: false });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    pages.push({
      src: canvas.toDataURL("image/jpeg", 0.85),
      width: canvas.width,
      height: canvas.height,
      page: pageNo,
    });
    page.cleanup?.();
    canvas.width = canvas.height = 0; // 及时释放内存
    onProgress?.(pageNo / pdf.numPages);
  }
  return pages;
}
