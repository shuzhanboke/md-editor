// Typora 对标功能 + 打开文件链路验证
import { chromium } from "@playwright/test";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.stack || e.message));
let passed = 0, failed = 0;
const ok = (n) => { console.log(`✓ ${n}`); passed++; };
const bad = (n, m) => { console.log(`✗ ${n}${m ? " — " + m : ""}`); failed++; };

try {
  await page.goto("http://127.0.0.1:4173", { waitUntil: "networkidle" });
  ok("页面加载");

  // 1. 打开链路：文件树/拖入都以文件内容填充编辑器
  await page.evaluate(() => {
    window.__app.newTab("# 外部文件标题\n\n这是真正的外部内容。", "external.md", "D:\\tmp\\external.md");
  });
  await page.waitForTimeout(300);
  const source = await page.evaluate(() => window.__app.editor.getContent());
  const dom = await page.locator("#editor").textContent();
  if (source.includes("外部文件标题") && dom.includes("真正的外部内容")) ok("打开 md 文件显示文件内容");
  else bad("打开 md 文件显示文件内容", `source=${source.slice(0, 40)} dom=${dom.slice(0, 40)}`);

  // 2. _openFileTab 异常内容防护
  const before = await page.evaluate(() => window.__app.editor.getContent());
  await page.evaluate(() => window.__app._openFileTab(undefined, "bad.md", "D:\\tmp\\bad.md"));
  const after = await page.evaluate(() => window.__app.editor.getContent());
  if (before === after) ok("异常读取结果不覆盖编辑器");
  else bad("异常读取结果不覆盖编辑器", `${before.slice(0, 20)} -> ${after.slice(0, 20)}`);

  // 3. Ctrl+F 查找面板
  await page.keyboard.press("Control+f");
  await page.waitForTimeout(150);
  if (await page.locator("#find-panel:not(.hidden)").count()) ok("Ctrl+F 打开查找面板");
  else bad("Ctrl+F 打开查找面板");

  await page.fill("#find-input", "外部文件标题");
  await page.waitForTimeout(200);
  const hits = await page.locator("#editor .find-hit").count();
  const countText = await page.locator("#find-count").textContent();
  if (hits >= 1 && countText.includes("1 /")) ok(`查找命中高亮 (${hits} 处)`);
  else bad("查找命中高亮", `hits=${hits} count=${countText}`);

  // 4. 替换
  await page.fill("#replace-input", "替换后的标题");
  await page.click("#replace-all");
  await page.waitForTimeout(200);
  const replaced = await page.evaluate(() => window.__app.editor.getContent());
  if (replaced.includes("替换后的标题") && !replaced.includes("外部文件标题")) ok("全部替换生效");
  else bad("全部替换生效", replaced.slice(0, 60));

  // 5. Esc 关闭查找
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  if (await page.locator("#find-panel.hidden").count()) ok("Esc 关闭查找面板");
  else bad("Esc 关闭查找面板");

  // 6. 打字机模式
  await page.click("#btn-typewriter");
  if (await page.locator("#editor.typewriter").count()) ok("打字机模式开启");
  else bad("打字机模式开启");
  await page.click("#btn-typewriter");

  // 7. 聚焦模式
  await page.click("#btn-focus");
  if (await page.locator("#editor.focus-mode").count()) ok("聚焦模式开启");
  else bad("聚焦模式开启");
  await page.click("#btn-focus");

  // 8. 块拖拽手柄存在
  const handleStyle = await page.locator("#editor > p").first().evaluate((el) => getComputedStyle(el, "::before").content);
  if (handleStyle && handleStyle !== "none") ok(`块拖拽手柄样式存在 (${handleStyle})`);
  else bad("块拖拽手柄样式存在", handleStyle);

  if (errors.length) bad("运行时无 JS 异常", errors.join(" | "));
  else ok("运行时无 JS 异常");
} catch (e) {
  bad("测试执行", e.stack || e.message);
} finally {
  await browser.close();
  console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}
