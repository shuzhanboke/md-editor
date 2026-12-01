// OCR 验证：中文图片 → Markdown；纯图片 PDF（无文本层）自动回退 OCR
// 用法：node test/ocr-test.mjs [baseUrl]   默认 http://127.0.0.1:4173
// OCR 资源随站点本地提供（/ocr），首次加载约 24MB，无需 CDN。
import { chromium } from "@playwright/test";

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const proxyServer = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
const browser = await chromium.launch(
  proxyServer ? { proxy: { server: proxyServer, bypass: "localhost,127.0.0.1" } } : {}
);
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.stack || e.message));
let passed = 0, failed = 0;
const ok = (n) => { console.log(`✓ ${n}`); passed++; };
const bad = (n, m) => { console.log(`✗ ${n}${m ? " — " + m : ""}`); failed++; };
const KEY = "测试";

/** 生成一张纯中文文字图片 */
async function makeImage() {
  const p = await browser.newPage({ viewport: { width: 900, height: 260 } });
  await p.setContent(
    `<body style="margin:0;background:#fff;display:flex;align-items:center;justify-content:center;height:260px">
       <div style="font-family:'Microsoft YaHei','SimHei',sans-serif;font-size:96px;font-weight:700;color:#000;letter-spacing:8px">中文${KEY}</div>
     </body>`
  );
  const buf = await p.screenshot({ type: "png" });
  await p.close();
  return buf;
}

/** 把图片塞进 PDF，生成无文本层的"扫描件" */
async function makeScannedPdf(png) {
  const p = await browser.newPage();
  await p.setContent(`<body style="margin:0"><img src="data:image/png;base64,${png.toString("base64")}" style="width:100%"/></body>`);
  const buf = await p.pdf({ format: "A4", printBackground: true });
  await p.close();
  return buf;
}

/** 生成一张带标题、段落、表格的图片，验证 OCR 不是流水文本 */
async function makeStructuredImage() {
  const p = await browser.newPage({ viewport: { width: 1100, height: 720 }, deviceScaleFactor: 1 });
  await p.setContent(`
    <body style="margin:0;background:#fff;padding:56px;font-family:'Microsoft YaHei','SimHei',sans-serif;color:#111">
      <h1 style="font-size:44px;margin:0 0 28px">巡检报告</h1>
      <p style="font-size:26px;line-height:1.7;margin:0 0 28px">本期共执行巡检任务78次，完整完成68次，累计运行33小时。</p>
      <table style="border-collapse:collapse;width:100%;font-size:26px">
        <tr><th style="border:1px solid #999;padding:10px;text-align:left">项目</th><th style="border:1px solid #999;padding:10px;text-align:left">数值</th></tr>
        <tr><td style="border:1px solid #999;padding:10px">任务数量</td><td style="border:1px solid #999;padding:10px">78次</td></tr>
        <tr><td style="border:1px solid #999;padding:10px">完成数量</td><td style="border:1px solid #999;padding:10px">68次</td></tr>
      </table>
    </body>`);
  const buf = await p.screenshot({ type: "png" });
  await p.close();
  return buf;
}

async function runConvert(name, mime, buffer) {
  await page.click("#btn-convert");
  await page.waitForTimeout(200);
  await page.locator("#convert-file").setInputFiles({ name, mimeType: mime, buffer });
  await page.waitForTimeout(300);
  const from = await page.locator("#convert-from").inputValue();
  await page.selectOption("#convert-to", "markdown");
  await page.click("#convert-run");
  let status = "";
  for (let i = 0; i < 70; i++) {
    await page.waitForTimeout(5000);
    status = await page.locator("#convert-status").textContent();
    if (/转换完成|失败|无法|超时/.test(status)) break;
  }
  const text = await page.locator("#convert-preview").textContent();
  await page.keyboard.press("Escape");
  return { from, status, text };
}

try {
  await page.goto(BASE, { waitUntil: "networkidle" });
  ok(`页面加载 ${BASE}`);

  const png = await makeImage();
  const pdf = await makeScannedPdf(png);

  // 1. 图片 OCR
  const img = await runConvert("ocr-中文.png", "image/png", png);
  if (img.from === "image") ok("图片自动识别为 image 源格式");
  else bad("图片自动识别为 image 源格式", img.from);
  if (img.text.includes(KEY)) ok(`图片 OCR 识别到关键词「${KEY}」`);
  else bad(`图片 OCR 识别到关键词「${KEY}」`, `${img.status} | ${img.text.slice(0, 120)}`);

  // 2. 带版面结构的图片：标题、段落、表格都要还原
  const structured = await runConvert("structured.png", "image/png", await makeStructuredImage());
  if (/^#{1,3}\s+.*巡检报告/m.test(structured.text)) ok("OCR 还原标题层级");
  else bad("OCR 还原标题层级", structured.text.slice(0, 120));
  if (/\|\s*项目\s*\|\s*数值\s*\|/.test(structured.text)) ok("OCR 还原表格");
  else bad("OCR 还原表格", structured.text.slice(0, 240));
  if (/[\u4e00-\u9fff] [\u4e00-\u9fff]/.test(structured.text)) bad("中文之间无多余空格", structured.text.slice(0, 120));
  else ok("中文之间无多余空格");

  // 3. 纯图片 PDF（无文本层）→ 自动回退 OCR
  const scan = await runConvert("scan.pdf", "application/pdf", pdf);
  if (scan.from === "pdf") ok("扫描件识别为 PDF 源格式");
  else bad("扫描件识别为 PDF 源格式", scan.from);
  if (scan.text.includes(KEY)) ok(`扫描版 PDF 自动回退 OCR，识别到「${KEY}」`);
  else bad(`扫描版 PDF 自动回退 OCR，识别到「${KEY}」`, `${scan.status} | ${scan.text.slice(0, 120)}`);

  if (errors.length) bad("运行时无 JS 异常", errors.join(" | "));
  else ok("运行时无 JS 异常");
} catch (e) {
  bad("测试执行", e.stack || e.message);
} finally {
  await browser.close();
  console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}
