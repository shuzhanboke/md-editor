// 会话恢复验证：启动时恢复上次打开的文档，而非每次显示欢迎页
import { chromium } from "@playwright/test";

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.stack || e.message));
page.on("dialog", (d) => d.accept());
let passed = 0, failed = 0;
const ok = (n) => { console.log(`✓ ${n}`); passed++; };
const bad = (n, m) => { console.log(`✗ ${n}${m ? " — " + m : ""}`); failed++; };
const URL = "http://127.0.0.1:4173";

try {
  // 1. 首次启动（无会话记录）→ 欢迎页
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  let name = await page.locator("#current-file-name").textContent();
  if (name.includes("欢迎")) ok("首次启动显示欢迎页");
  else bad("首次启动显示欢迎页", `name=${name}`);

  // 2. 打开两个文档，第二个为活动标签；第二个有未保存修改
  await page.evaluate(() => {
    window.__app.newTab("# 文档 A\n\n内容 A", "a.md", "D:\\tmp\\a.md");
    window.__app.newTab("# 文档 B\n\n内容 B（未保存）", "b-untitled.md");
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__app._onContentChange("# 文档 B\n\n内容 B（未保存，已编辑）", true));
  await page.waitForTimeout(500);
  const snap = await page.evaluate(() => JSON.parse(localStorage.getItem("md-session") || "null"));
  if (snap && snap.tabs.length === 2 && snap.tabs.every((t) => t.name !== "欢迎.md"))
    ok("会话快照包含 2 个标签且排除欢迎页");
  else bad("会话快照包含 2 个标签且排除欢迎页", JSON.stringify(snap?.tabs?.map((t) => t.name)));

  // 3. 刷新 → 恢复标签列表与活动标签，欢迎页不再出现
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  const tabs = await page.evaluate(() => window.__app.tabs.map((t) => ({ name: t.name, dirty: t.dirty, content: t.content })));
  const activeId = await page.evaluate(() => window.__app.activeTabId);
  const activeName = await page.locator("#current-file-name").textContent();
  const domText = await page.locator("#editor").textContent();

  if (tabs.length === 2 && tabs.some((t) => t.name === "a.md") && tabs.some((t) => t.name === "b-untitled.md"))
    ok("刷新后恢复 2 个标签");
  else bad("刷新后恢复 2 个标签", JSON.stringify(tabs.map((t) => t.name)));
  if (!tabs.some((t) => t.name === "欢迎.md") && !domText.includes("欢迎使用"))
    ok("刷新后不再出现欢迎页");
  else bad("刷新后不再出现欢迎页", domText.slice(0, 40));
  if (activeName.includes("b-untitled.md")) ok("恢复活动标签为上次所在标签");
  else bad("恢复活动标签为上次所在标签", `active=${activeName}`);
  if (tabs.find((t) => t.name === "b-untitled.md")?.dirty && tabs.find((t) => t.name === "b-untitled.md")?.content.includes("已编辑"))
    ok("未保存内容原样恢复且保持 dirty 标记");
  else bad("未保存内容原样恢复且保持 dirty 标记", JSON.stringify(tabs.find((t) => t.name === "b-untitled.md")));
  if (activeName.includes("•")) ok("活动标签标题带未保存标记 •");
  else bad("活动标签标题带未保存标记 •", activeName);

  // 4. 切换标签后刷新 → 活动标签跟随
  await page.evaluate(() => {
    const a = window.__app.tabs.find((t) => t.name === "a.md");
    window.__app._activateTab(a.id);
  });
  await page.waitForTimeout(500);
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  name = await page.locator("#current-file-name").textContent();
  if (name.includes("a.md")) ok("切换标签后刷新，恢复为最后激活的标签");
  else bad("切换标签后刷新，恢复为最后激活的标签", name);

  // 5. 关闭全部标签后刷新 → 保持无文档（不再回欢迎页，也不再自动造未命名.md）
  await page.evaluate(() => {
    for (const t of [...window.__app.tabs]) window.__app.closeTab(t.id);
  });
  await page.waitForTimeout(500);
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  const dom2 = await page.locator("#editor").textContent();
  name = await page.locator("#current-file-name").textContent();
  const count2 = await page.evaluate(() => window.__app.tabs.length);
  if (!dom2.includes("欢迎使用") && !name.includes("欢迎") && count2 === 0)
    ok("关闭全部标签后保持无文档，不再回欢迎页");
  else bad("关闭全部标签后保持无文档，不再回欢迎页", `count=${count2} name=${name} dom=${dom2.slice(0, 30)}`);

  // 6. 损坏的会话数据不导致崩溃
  // 用新页面注入损坏数据：旧页面的 beforeunload 会正常写回干净会话
  const page2 = await context.newPage();
  await page2.addInitScript(() => localStorage.setItem("md-session", "{not json"));
  await page2.goto(URL, { waitUntil: "networkidle" });
  await page2.waitForTimeout(600);
  const count = await page2.evaluate(() => window.__app.tabs.length);
  await page2.close();
  if (count >= 1) ok("损坏的会话数据被忽略且应用可用");
  else bad("损坏的会话数据被忽略且应用可用", `tabs=${count}`);

  if (errors.length) bad("运行时无 JS 异常", errors.join(" | "));
  else ok("运行时无 JS 异常");
} catch (e) {
  bad("测试执行", e.stack || e.message);
} finally {
  await browser.close();
  console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}
