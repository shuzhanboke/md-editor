// Web 版（浏览器）能力验证：桌面版专属入口隐藏、保存降级为下载、拖入文件可打开
// 用法：node test/web-mode.mjs [baseUrl]   默认 https://md-editor.shuzhan.one
import { chromium } from "@playwright/test";

const BASE = process.argv[2] || "https://md-editor.shuzhan.one";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.stack || e.message));
page.on("dialog", (d) => d.accept());
let passed = 0, failed = 0;
const ok = (n) => { console.log(`✓ ${n}`); passed++; };
const bad = (n, m) => { console.log(`✗ ${n}${m ? " — " + m : ""}`); failed++; };

try {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  ok(`页面加载 ${BASE}`);

  // 1. 桌面版专属按钮应隐藏
  const hidden = await page.evaluate(() =>
    ["btn-git", "btn-graph", "btn-publish"].map((id) => {
      const el = document.getElementById(id);
      return { id, hidden: !el || getComputedStyle(el).display === "none" || el.classList.contains("hidden") };
    })
  );
  if (hidden.every((h) => h.hidden)) ok("桌面版专属按钮已隐藏（Git/图谱/发布）");
  else bad("桌面版专属按钮已隐藏", JSON.stringify(hidden));

  // 2. 侧边栏显示 Web 版引导，而不是"选择文件夹"
  const guide = await page.locator("#file-tree").textContent();
  if (guide.includes("Web 版") && !guide.includes("尚未选择工作区目录")) ok("侧边栏显示 Web 版引导");
  else bad("侧边栏显示 Web 版引导", guide.trim().slice(0, 40));

  // 3. 保存降级为下载
  await page.evaluate(() => window.__app.newTab("# 在线测试\n\n这是 Web 版保存测试。", "web-test.md"));
  await page.waitForTimeout(400);
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 8000 }).catch(() => null),
    page.click("#btn-save"),
  ]);
  if (download && download.suggestedFilename().includes("web-test")) ok(`保存触发下载（${download.suggestedFilename()}）`);
  else bad("保存触发下载", download ? download.suggestedFilename() : "未捕获 download 事件");

  // 4. 拖入 md 文件应打开为新标签
  await page.evaluate(async () => {
    const dt = new DataTransfer();
    dt.items.add(new File(["# 拖入的标题\n\n拖入内容正文。"], "dropped.md", { type: "text/markdown" }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(700);
  const tabs = await page.evaluate(() => window.__app.tabs.map((t) => t.name));
  const dom = await page.locator("#editor").textContent();
  if (tabs.includes("dropped.md") && dom.includes("拖入内容正文")) ok("拖入 md 文件自动打开");
  else bad("拖入 md 文件自动打开", `tabs=${JSON.stringify(tabs)} dom=${dom.slice(0, 30)}`);

  // 5. 转换中心可打开且能识别当前文档
  await page.click("#btn-convert");
  await page.waitForTimeout(400);
  const modalVisible = await page.locator("#convert-modal:not(.hidden)").count();
  if (modalVisible) ok("转换面板可打开");
  else bad("转换面板可打开");
  await page.keyboard.press("Escape");

  if (errors.length) bad("运行时无 JS 异常", errors.join(" | "));
  else ok("运行时无 JS 异常");
} catch (e) {
  bad("测试执行", e.stack || e.message);
} finally {
  await browser.close();
  console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}
