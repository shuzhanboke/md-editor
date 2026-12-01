// 格式转换中心功能验证（Playwright + Chromium）
// 覆盖：面板交互、格式兼容矩阵、MD→Word、PDF→Markdown

import { chromium } from "@playwright/test";

const BASE = "http://127.0.0.1:4173";
let passed = 0, failed = 0;
const ok = (name) => { console.log(`✓ ${name}`); passed++; };
const bad = (name, msg) => { console.log(`✗ ${name}${msg ? " — " + msg : ""}`); failed++; };

/** 生成一个最小但结构完整的 PDF（含一行文本） */
function makePdf(text) {
  const stream = `BT\n/F1 24 Tf\n72 700 Td\n(${text}) Tj\nET\n`;
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${Buffer.byteLength(stream)}>>\nstream\n${stream}endstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => { pdf += `${String(o).padStart(10, "0")} 00000 n \n`; });
  pdf += `trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.stack || e.message));

try {
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 20000 });
  ok("页面加载");

  // 1. 转换中心按钮与面板
  if (await page.locator("#btn-convert").count()) ok("转换中心按钮存在"); else bad("转换中心按钮存在");
  await page.click("#btn-convert");
  await page.waitForTimeout(300);
  if (await page.locator("#convert-modal:not(.hidden)").count()) ok("转换面板打开"); else bad("转换面板打开");

  // 2. 格式兼容矩阵：PDF 可转 Markdown / Word / HTML / EPUB，但不能转 PDF 本身
  await page.selectOption("#convert-from", "pdf");
  const enabled = await page.locator("#convert-to option:not([disabled])").evaluateAll(
    (els) => els.map((e) => e.value)
  );
  if (["markdown", "word", "html", "epub"].every((v) => enabled.includes(v)) && !enabled.includes("pdf")) {
    ok("PDF 目标格式约束正确");
  } else {
    bad("PDF 目标格式约束正确", JSON.stringify(enabled));
  }

  // 3. 当前文档 → Word
  await page.click("#convert-close");
  await page.click("#btn-export");
  await page.selectOption("#convert-to", "word");
  const fromDisabled = await page.locator("#convert-from").isDisabled();
  if (fromDisabled) ok("当前文档模式锁定源格式"); else bad("当前文档模式锁定源格式");
  await page.click("#convert-run");
  await page.waitForSelector("#convert-result:not(.hidden)", { timeout: 20000 });
  const meta = await page.locator("#convert-result-meta").textContent();
  if (meta && meta.includes(".docx")) ok(`Markdown → Word 生成成功 (${meta})`); else bad("Markdown → Word 生成成功", meta);

  // 4. PDF → Markdown
  await page.click("#convert-close");
  await page.click("#btn-convert");
  await page.setInputFiles("#convert-file", {
    name: "sample.pdf",
    mimeType: "application/pdf",
    buffer: makePdf("Hello PDF World"),
  });
  await page.waitForTimeout(500);
  const fromVal = await page.locator("#convert-from").inputValue();
  if (fromVal === "pdf") ok("上传 PDF 自动识别源格式"); else bad("上传 PDF 自动识别源格式", fromVal);
  await page.selectOption("#convert-to", "markdown");
  await page.click("#convert-run");
  await page.waitForSelector("#convert-result:not(.hidden)", { timeout: 25000 });
  const preview = await page.locator("#convert-preview").textContent();
  if (preview && /Hello PDF World/i.test(preview)) ok("PDF → Markdown 文本还原");
  else bad("PDF → Markdown 文本还原", preview?.slice(0, 120));

  // 5. 不支持格式提示
  await page.click("#convert-close");
  await page.click("#btn-convert");
  await page.setInputFiles("#convert-file", {
    name: "unknown.xyz",
    mimeType: "application/octet-stream",
    buffer: Buffer.from([137, 80, 78, 71]),
  });
  await page.waitForTimeout(300);
  const status = await page.locator("#convert-status").textContent();
  if (status && status.includes("不支持")) ok("不支持格式给出明确提示"); else bad("不支持格式给出明确提示", status);

  // 6. 结果区默认隐藏 + 同源同目标禁用
  await page.click("#convert-close");
  await page.click("#btn-convert");
  const resultHidden = await page.locator("#convert-result").evaluate((el) => getComputedStyle(el).display === "none");
  if (resultHidden) ok("转换结果区默认隐藏"); else bad("转换结果区默认隐藏");
  // 重置为当前文档（markdown），避免上一步的源格式残留影响同源断言
  await page.click("#convert-usecurrent");
  const currentFrom = await page.locator("#convert-from").inputValue();
  const sameDisabled = await page.locator(`#convert-to option[value="${currentFrom}"]`).isDisabled();
  if (sameDisabled) ok("同源同目标已禁用"); else bad("同源同目标已禁用", currentFrom);

  // 7. Markdown → EPUB
  await page.click("#convert-usecurrent");
  await page.selectOption("#convert-to", "epub");
  await page.click("#convert-run");
  await page.waitForSelector("#convert-result:not(.hidden)", { timeout: 20000 });
  const epubMeta = await page.locator("#convert-result-meta").textContent();
  if (epubMeta && epubMeta.includes(".epub")) ok(`EPUB 转换成功 (${epubMeta})`); else bad("EPUB 转换成功", epubMeta);

  // 8. ESC 关闭弹窗
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  const escClosed = await page.locator("#convert-modal").evaluate((el) => el.classList.contains("hidden"));
  if (escClosed) ok("ESC 关闭弹窗"); else bad("ESC 关闭弹窗");

  // 9. 发布面板替代数字 prompt（Web 版隐藏该入口，此时只校验隐藏行为）
  const publishVisible = await page.locator("#btn-publish").isVisible();
  if (!publishVisible) {
    ok("Web 版隐藏发布入口（依赖本地目录）");
  } else {
    await page.click("#btn-publish");
    await page.waitForTimeout(150);
    const pubCount = await page.locator("#publish-modal:not(.hidden) .publish-item").count();
    if (pubCount >= 4) ok(`发布平台列表渲染 (${pubCount} 项)`); else bad("发布平台列表渲染", String(pubCount));
    await page.keyboard.press("Escape");
  }

  // 10. 窄窗口标题栏无重叠 + 状态栏反馈
  await page.setViewportSize({ width: 820, height: 700 });
  await page.waitForTimeout(200);
  const overlap = await page.evaluate(() => {
    const left = document.querySelector(".current-file-name").getBoundingClientRect();
    const right = document.querySelector(".titlebar-right").getBoundingClientRect();
    return left.right > right.left + 1;
  });
  if (!overlap) ok("窄窗口标题栏无重叠"); else bad("窄窗口标题栏无重叠");
  if (await page.locator("#status-cursor").count()) ok("状态栏光标位置存在"); else bad("状态栏光标位置存在");

  if (errors.length) bad("运行时无 JS 异常", errors.join(" | "));
  else ok("运行时无 JS 异常");
} catch (e) {
  bad("测试执行", e.message);
} finally {
  await browser.close();
  console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}
