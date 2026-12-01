// 验证「把文件拖到 exe 图标上启动」的链路：
// Windows 会把路径作为命令行参数传入，Rust 通过 get_startup_files 暴露，
// 前端应在启动时打开该文件，而不是恢复上次的空白「未命名.md」。
// 用法：node test/startup-files.mjs [baseUrl]   默认 http://127.0.0.1:4173
import { chromium } from "@playwright/test";

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const FILE = "C:\\docs\\启动文档.md";
const CONTENT = "# 启动文档\n\n这是拖到 exe 图标上打开的内容。";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

let pass = 0;
let fail = 0;
const ok = (n) => { console.log(`✓ ${n}`); pass++; };
const bad = (n, m) => { console.log(`✗ ${n}${m ? " — " + m : ""}`); fail++; };

// 模拟 Tauri 环境：启动参数里有文件，且上次会话留着一个空白未命名文档
await page.addInitScript(({ file, content }) => {
  localStorage.setItem("md-session", JSON.stringify({
    activeTabId: "old-empty",
    tabs: [{ id: "old-empty", path: null, name: "未命名.md", content: "", dirty: false }],
  }));
  localStorage.setItem("md-session-seen", "1");
  window.__startupCalls = 0;
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd) => {
      if (cmd === "get_startup_files") {
        window.__startupCalls++;
        return [file];
      }
      if (cmd === "read_file") return content;
      if (cmd === "get_default_dir") return "C:\\docs";
      if (cmd === "file_exists") return true;
      if (cmd === "list_dir") return [];
      return null;
    },
  };
}, { file: FILE, content: CONTENT });

try {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const state = await page.evaluate(() => ({
    names: window.__app.tabs.map((t) => t.name),
    contents: window.__app.tabs.map((t) => t.content),
    activeName: window.__app.tabs.find((t) => t.id === window.__app.activeTabId)?.name,
    calls: window.__startupCalls,
  }));

  if (state.names.length === 1 && state.names[0] === "启动文档.md") ok("启动参数中的文件被打开");
  else bad("启动参数中的文件被打开", JSON.stringify(state.names));

  if (!state.names.includes("未命名.md")) ok("空白未命名标签没有被恢复");
  else bad("空白未命名标签没有被恢复");

  if (state.contents[0] === CONTENT) ok("编辑器内容是启动文件的内容");
  else bad("编辑器内容是启动文件的内容", String(state.contents[0]).slice(0, 80));

  if (state.activeName === "启动文档.md") ok("启动文件成为活动标签");
  else bad("启动文件成为活动标签", state.activeName);

  if (state.calls === 1) ok("启动参数只读取一次");
  else bad("启动参数只读取一次", `calls=${state.calls}`);

  // 测试里用假的 __TAURI_INTERNALS__，事件监听的 transformCallback 缺失属于桩实现问题
  const realErrors = errors.filter((e) => !e.includes("transformCallback"));
  if (realErrors.length === 0) ok("运行时无 JS 异常");
  else bad("运行时无 JS 异常", realErrors.join("; ").slice(0, 200));
} finally {
  await browser.close();
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
