// 验证空白「未命名.md」可以真正关闭，且重启后不会自己冒出来
import { chromium } from "@playwright/test";

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

let pass = 0;
let fail = 0;
const ok = (n) => { console.log(`✓ ${n}`); pass++; };
const bad = (n, m) => { console.log(`✗ ${n}${m ? " — " + m : ""}`); fail++; };

try {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(300);

  // 先清掉首启动自带的欢迎页，再造两个标签
  await page.evaluate(async () => {
    for (const t of [...window.__app.tabs]) await window.__app.closeTab(t.id);
    window.__app.newTab("# 文档 A", "a.md");
    window.__app.newTab("", "未命名.md");
  });
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const ids = window.__app.tabs.map((t) => t.id);
    window.__app.closeTab(ids[0]);
  });
  await page.waitForTimeout(100);
  const before = await page.evaluate(() => window.__app.tabs.map((t) => t.name));
  if (before.length === 1 && before[0] === "未命名.md") ok("准备：只剩一个未命名.md");
  else bad("准备：只剩一个未命名.md", JSON.stringify(before));

  await page.evaluate(() => window.__app.closeTab(window.__app.tabs[0].id));
  await page.waitForTimeout(500);
  let state = await page.evaluate(() => ({
    count: window.__app.tabs.length,
    active: window.__app.activeTabId,
    editor: window.__app.editor.getContent(),
    title: document.getElementById("current-file-name").textContent,
    snap: JSON.parse(localStorage.getItem("md-session") || "null"),
  }));

  if (state.count === 0 && state.active === null) ok("最后一个标签可关闭，不再自动生成未命名.md");
  else bad("最后一个标签可关闭，不再自动生成未命名.md", `count=${state.count} active=${state.active}`);

  if (state.editor === "") ok("关闭后编辑区清空");
  else bad("关闭后编辑区清空", state.editor.slice(0, 60));

  if (state.title === "无文档") ok("标题栏显示无文档");
  else bad("标题栏显示无文档", state.title);

  if (state.snap && state.snap.empty === true && state.snap.tabs.length === 0)
    ok("会话记录标记为空状态");
  else bad("会话记录标记为空状态", JSON.stringify(state.snap));

  // 刷新后不应冒出未命名.md
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  state = await page.evaluate(() => ({
    count: window.__app.tabs.length,
    names: window.__app.tabs.map((t) => t.name),
  }));
  if (state.count === 0) ok("重启后保持无文档状态");
  else bad("重启后保持无文档状态", JSON.stringify(state.names));

  // 无文档时新建仍然可用
  await page.click("#btn-new");
  await page.waitForTimeout(300);
  const afterNew = await page.evaluate(() => window.__app.tabs.map((t) => t.name));
  if (afterNew.length === 1 && afterNew[0] === "未命名.md") ok("无文档时可正常新建");
  else bad("无文档时可正常新建", JSON.stringify(afterNew));

  if (errors.length === 0) ok("运行时无 JS 异常");
  else bad("运行时无 JS 异常", errors.join("; ").slice(0, 200));
} finally {
  await browser.close();
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
