// 主应用：标签页、文件操作、主题、侧边栏、大纲、快捷键
import "highlight.js/styles/github.css";
import "katex/dist/katex.min.css";
import { Editor } from "./editor.js";
import { parseMarkdown, extractInlineMath, restoreInlineMath } from "./markdown.js";
import { reinitMermaid } from "./postrender.js";
import * as api from "./api.js";
import {
  fileToMarkdown, markdownToDocx, detectFormat, extOf, canConvert,
  downloadBlob, textBlob, formatLabel, friendlyError, ConvertError,
  pdfToIR, pdfToPageImages, irToDocx, pageImagesToDocx, irToMarkdown,
  ocrPdf, toUint8Array,
} from "./convert/index.js";

const WELCOME = `# 欢迎使用 MD 编辑器 👋

这是一款 **本地 Markdown 编辑器**，灵感来自 Typora。

## 主要特性

- 所见即所得的即时渲染
- 代码块语法高亮、表格、任务列表、引用块
- 数学公式（KaTeX）：行内 $E=mc^2$ 与块级
- Mermaid 流程图
- 多标签页、文件树侧边栏、大纲面板
- **格式转换中心**：PDF / Word / Markdown / HTML 互转
- 拖入文件自动识别格式并打开
- 浅色 / 暗色主题切换

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 新建 | Ctrl + N |
| 打开（全格式） | Ctrl + O |
| 保存 | Ctrl + S |
| 切换主题 | Ctrl + Shift + T |
| 全局搜索 | Ctrl + Shift + F |

## 代码示例

\`\`\`rust
fn main() {
    println!("Hello, Markdown!");
}
\`\`\`

## 数学公式

$$
\\int_0^{\\infty} e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}
$$

## 任务列表

- [x] 本地即时渲染
- [x] 语法高亮
- [ ] 更多主题

> 开始你的创作吧！
`;

class App {
  constructor() {
    this.tabs = []; // {id, path, name, content, dirty, editor}
    this.activeTabId = null;
    // 从 localStorage 恢复上次状态（侧边栏、大纲、主题）
    this.theme = localStorage.getItem("md-theme") || "light";
    this.sidebarCollapsed = localStorage.getItem("md-sidebar") !== "open";
    this.outlineCollapsed = localStorage.getItem("md-outline") !== "open";
    this.currentDir = localStorage.getItem("md-lastdir") || null;
    this.typewriter = localStorage.getItem("md-typewriter") === "on";
    this.focusMode = localStorage.getItem("md-focus") === "on";
    this.findMatches = [];
    this.findIndex = -1;

    this.editorEl = document.getElementById("editor");
    this.editor = null;
    this.saveTimer = null;

    this._initEditor();
    this._bindUI();
    this._loadInitialContent();
    // 窗口关闭前同步写入会话，避免防抖定时器未触发而丢失
    window.addEventListener("beforeunload", () => this._writeSession());
  }

  _initEditor() {
    this.editor = new Editor(
      this.editorEl,
      (content, dirty) => this._onContentChange(content, dirty),
      (headings) => this._renderOutline(headings)
    );
  }

  _bindUI() {
    document.getElementById("btn-new").addEventListener("click", () => this.newTab());
    document.getElementById("btn-open").addEventListener("click", () => this.openFile());
    document.getElementById("btn-save").addEventListener("click", () => this.saveCurrent());
    document.getElementById("btn-export").addEventListener("click", () => this.openConvertPanel(true));
    document.getElementById("btn-convert").addEventListener("click", () => this.openConvertPanel(false));
    document.getElementById("btn-theme").addEventListener("click", () => this.toggleTheme());
    document.getElementById("btn-outline").addEventListener("click", () => this.toggleOutline());
    document.getElementById("btn-sidebar").addEventListener("click", () => this.toggleSidebar());

    // 全局快捷键
    document.addEventListener("keydown", (e) => this._onGlobalKey(e));
    // 光标位置反馈 + 打字机/聚焦模式跟随
    document.addEventListener("selectionchange", () => {
      this._updateCursor();
      this._followCursor();
    });

    // 文件拖拽打开：自动识别格式，非 Markdown 先转换再打开
    api.onFileDrop((files) => this._handleDroppedFiles(files));
    api.onFileDropHover((ok) => document.body.classList.toggle("file-drop-active", !!ok));

    // 右键上下文菜单（复制为 HTML/纯文本/源码）
    this._initContextMenu();

    // 全局搜索面板事件
    document.getElementById("search-input").addEventListener("input", () => this.doSearch());
    document.getElementById("search-use-regex").addEventListener("change", () => this.doSearch());
    document.getElementById("search-close").addEventListener("click", () => {
      document.getElementById("search-panel").classList.add("hidden");
    });

    // 图片粘贴/拖拽到编辑器自动保存到 assets
    this._initImagePaste();

    // 自定义 CSS
    document.getElementById("btn-customcss").addEventListener("click", () => this.toggleCustomCss());
    document.getElementById("css-close").addEventListener("click", () => this.toggleCustomCss());
    document.getElementById("css-apply").addEventListener("click", () => this.applyCustomCss());
    document.getElementById("css-reset").addEventListener("click", () => this.resetCustomCss());
    // 启动时加载自定义 CSS
    this._loadCustomCss();

    // Git 面板
    document.getElementById("btn-git").addEventListener("click", () => this.toggleGitPanel());
    document.getElementById("git-close").addEventListener("click", () => this.toggleGitPanel(false));
    document.getElementById("git-refresh").addEventListener("click", () => this.refreshGit());
    document.getElementById("git-stage-all").addEventListener("click", () => this.gitStageAll());
    document.getElementById("git-commit-btn").addEventListener("click", () => this.gitCommit());
    document.getElementById("git-push-btn").addEventListener("click", () => this.gitPush());
    document.getElementById("git-save-remote").addEventListener("click", () => this.gitSaveRemote());
    document.getElementById("git-init-btn").addEventListener("click", () => this.gitInitRepo());

    // 文档图谱
    document.getElementById("btn-graph").addEventListener("click", () => this.toggleGraph());
    document.getElementById("graph-close").addEventListener("click", () => this.toggleGraph(false));

    // 一键发布
    document.getElementById("btn-publish").addEventListener("click", () => this.openPublishPanel());
    document.getElementById("publish-close").addEventListener("click", () => document.getElementById("publish-modal").classList.add("hidden"));
    document.getElementById("publish-add").addEventListener("click", () => this._addPublishPlatform());

    // 格式工具栏
    this._initFormatToolbar();

    // 模式切换
    document.getElementById("btn-mode").addEventListener("click", () => this.toggleMode());

    // 格式转换中心
    this._bindConvertUI();

    // Typora 式编辑增强
    this._bindFindReplace();
    this._initBlockDrag();
    document.getElementById("btn-typewriter").addEventListener("click", () => this.toggleTypewriter());
    document.getElementById("btn-focus").addEventListener("click", () => this.toggleFocusMode());
  }

  /** 块拖拽排序：从块左侧手柄区域按下并拖动 */
  _initBlockDrag() {
    let dragging = null;
    let dragOver = null;

    this.editorEl.addEventListener("mousedown", (e) => {
      if (this.editor.editing || this.editor.suppress || e.button !== 0) return;
      const block = e.target.closest("#editor > *");
      if (!block || !block.dataset.blockIndex) return;
      const rect = block.getBoundingClientRect();
      // 手柄区域：块左边界外侧 32~6px（对应 CSS ::before）
      if (e.clientX < rect.left - 32 || e.clientX > rect.left - 6) return;
      e.preventDefault();
      dragging = block;
      block.classList.add("drag-source");
      document.body.style.cursor = "grabbing";
    });

    document.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest("#editor > *");
      if (dragOver && dragOver !== target) dragOver.classList.remove("drag-over");
      if (target && target !== dragging && this.editorEl.contains(target)) {
        target.classList.add("drag-over");
        dragOver = target;
      } else {
        dragOver = null;
      }
    });

    document.addEventListener("mouseup", () => {
      if (!dragging) return;
      if (dragOver && dragOver !== dragging) {
        const from = Number(dragging.dataset.blockIndex);
        const to = Number(dragOver.dataset.blockIndex);
        dragOver.classList.remove("drag-over");
        if (Number.isInteger(from) && Number.isInteger(to)) this._reorderBlocks(from, to);
      }
      dragging.classList.remove("drag-source");
      dragging = null;
      dragOver = null;
      document.body.style.cursor = "";
    });
  }

  /** 按源码块索引重排 */
  _reorderBlocks(from, to) {
    if (this.editor.editingBlock) this.editor.commitBlockEdit();
    const parts = this.editor._splitSource(this.editor.getContent());
    if (from < 0 || from >= parts.length || to < 0 || to >= parts.length) return;
    const [moved] = parts.splice(from, 1);
    parts.splice(to, 0, moved);
    const next = parts.join("\n\n");
    this.editor.setContent(next);
    this._onContentChange(next, true);
    this._toast("已调整块顺序");
  }

  // ============ Typora 式编辑增强 ============

  /** 绑定文档内查找替换 */
  _bindFindReplace() {
    const input = document.getElementById("find-input");
    input.addEventListener("input", () => this._doFind(true));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this._findNavigate(e.shiftKey ? -1 : 1);
      }
    });
    document.getElementById("find-prev").addEventListener("click", () => this._findNavigate(-1));
    document.getElementById("find-next").addEventListener("click", () => this._findNavigate(1));
    document.getElementById("find-close").addEventListener("click", () => this.closeFindPanel());
    document.getElementById("replace-one").addEventListener("click", () => this._doReplace(false));
    document.getElementById("replace-all").addEventListener("click", () => this._doReplace(true));
  }

  /** 打开/关闭查找面板 */
  toggleFindPanel() {
    const panel = document.getElementById("find-panel");
    const willOpen = panel.classList.contains("hidden");
    panel.classList.toggle("hidden", !willOpen);
    if (willOpen) {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) document.getElementById("find-input").value = sel.toString().slice(0, 100);
      setTimeout(() => {
        const input = document.getElementById("find-input");
        input.focus();
        input.select();
      }, 30);
      this._doFind(true);
    } else {
      this._clearFindHighlights();
    }
  }

  closeFindPanel() {
    document.getElementById("find-panel").classList.add("hidden");
    this._clearFindHighlights();
  }

  _clearFindHighlights() {
    this.editorEl.querySelectorAll(".find-hit").forEach((el) => {
      const parent = el.parentNode;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
      parent.normalize();
    });
    this.findMatches = [];
    this.findIndex = -1;
  }

  /** 在当前文档中查找（在渲染 DOM 上高亮） */
  _doFind(reset) {
    const query = document.getElementById("find-input").value.trim();
    this._clearFindHighlights();
    if (!query) {
      document.getElementById("find-count").textContent = "0 / 0";
      return;
    }
    const walker = document.createTreeWalker(this.editorEl, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement?.closest(".find-hit") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);

    const lower = query.toLowerCase();
    this.findMatches = [];
    for (const node of nodes) {
      const text = node.textContent;
      let pos = text.toLowerCase().indexOf(lower);
      if (pos < 0) continue;
      const frag = document.createDocumentFragment();
      let from = 0;
      while (pos >= 0) {
        if (pos > from) frag.appendChild(document.createTextNode(text.slice(from, pos)));
        const mark = document.createElement("span");
        mark.className = "find-hit";
        mark.textContent = text.slice(pos, pos + query.length);
        frag.appendChild(mark);
        this.findMatches.push(mark);
        from = pos + query.length;
        pos = text.toLowerCase().indexOf(lower, from);
      }
      if (from < text.length) frag.appendChild(document.createTextNode(text.slice(from)));
      node.parentNode.replaceChild(frag, node);
    }
    this.findIndex = this.findMatches.length ? 0 : -1;
    this._updateFindState();
  }

  _updateFindState() {
    const total = this.findMatches?.length || 0;
    document.getElementById("find-count").textContent = total ? `${this.findIndex + 1} / ${total}` : `0 / 0`;
    this.findMatches?.forEach((m, i) => m.classList.toggle("current", i === this.findIndex));
    this.findMatches?.[this.findIndex]?.scrollIntoView({ block: "center" });
  }

  _findNavigate(dir) {
    if (!this.findMatches?.length) return;
    this.findIndex = (this.findIndex + dir + this.findMatches.length) % this.findMatches.length;
    this._updateFindState();
  }

  /** 替换：在 Markdown 源码层面操作，避免破坏渲染结构 */
  _doReplace(all) {
    const query = document.getElementById("find-input").value.trim();
    if (!query) return;
    const replacement = document.getElementById("replace-input").value;
    const source = this.editor.getContent();
    const count = source.split(query).length - 1;
    if (!count) {
      this._toast("未找到匹配项");
      return;
    }
    const next = all ? source.split(query).join(replacement) : this._replaceNth(source, query, replacement, this.findIndex + 1 || 1);
    this.editor.setContent(next);
    this._onContentChange(next, true);
    this._doFind(true);
    this._toast(all ? `已替换 ${count} 处` : "已替换 1 处");
  }

  _replaceNth(source, query, replacement, n) {
    let idx = -1;
    for (let i = 0; i < n; i++) idx = source.indexOf(query, idx + 1);
    return source.slice(0, idx) + replacement + source.slice(idx + query.length);
  }

  /** 打字机模式：光标所在行滚动到视口中央 */
  toggleTypewriter() {
    this.typewriter = !this.typewriter;
    this.editorEl.classList.toggle("typewriter", this.typewriter);
    document.getElementById("btn-typewriter").classList.toggle("active", this.typewriter);
    localStorage.setItem("md-typewriter", this.typewriter ? "on" : "off");
    this._toast(this.typewriter ? "打字机模式已开启" : "打字机模式已关闭");
  }

  /** 聚焦模式：淡化非当前块 */
  toggleFocusMode() {
    this.focusMode = !this.focusMode;
    this.editorEl.classList.toggle("focus-mode", this.focusMode);
    document.getElementById("btn-focus").classList.toggle("active", this.focusMode);
    localStorage.setItem("md-focus", this.focusMode ? "on" : "off");
    this._toast(this.focusMode ? "聚焦模式已开启" : "聚焦模式已关闭");
  }

  /** 打字机模式跟随光标；聚焦模式高亮当前块 */
  _followCursor() {
    if (!this.typewriter && !this.focusMode) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const node = sel.anchorNode;
    if (!node || !this.editorEl.contains(node)) return;
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    const block = el?.closest("p,h1,h2,h3,h4,h5,h6,li,pre,blockquote,tr");
    if (this.focusMode) {
      this.editorEl.querySelectorAll(".focus-current").forEach((b) => b.classList.remove("focus-current"));
      block?.classList.add("focus-current");
    }
    if (this.typewriter) {
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      const containerRect = document.getElementById("editor-container").getBoundingClientRect();
      if (rect.height) {
        const delta = rect.top - containerRect.top - containerRect.height / 2 + rect.height / 2;
        document.getElementById("editor-container").scrollTop += delta;
      }
    }
  }

  /** 绑定格式转换中心事件 */
  _bindConvertUI() {
    const modal = document.getElementById("convert-modal");
    const zone = document.getElementById("convert-dropzone");
    const fileInput = document.getElementById("convert-file");
    const fromSel = document.getElementById("convert-from");
    const toSel = document.getElementById("convert-to");

    document.getElementById("convert-close").addEventListener("click", () => modal.classList.add("hidden"));
    document.getElementById("convert-cancel").addEventListener("click", () => modal.classList.add("hidden"));
    document.getElementById("convert-run").addEventListener("click", () => this._runConvert());

    zone.addEventListener("click", (e) => {
      if (e.target.id === "convert-usecurrent") return;
      fileInput.click();
    });
    document.getElementById("convert-usecurrent").addEventListener("click", (e) => {
      e.stopPropagation();
      this.openConvertPanel(true);
    });
    fileInput.addEventListener("change", () => {
      if (fileInput.files?.[0]) this._setConvertSource(fileInput.files[0]);
      fileInput.value = "";
    });

    zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("dragover"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("dragover"));
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove("dragover");
      const file = e.dataTransfer?.files?.[0];
      if (file) this._setConvertSource(file);
    });

    fromSel.addEventListener("change", () => {
      this._updateConvertOptions();
    });
    toSel.addEventListener("change", () => {
      document.getElementById("convert-result").classList.add("hidden");
      this._updateConvertOptions();
    });

    document.getElementById("convert-open").addEventListener("click", () => this._openConvertResult());
    document.getElementById("convert-save").addEventListener("click", () => {
      const r = this.convertState?.result;
      if (!r?.blob) return;
      downloadBlob(r.blob, r.name);
      this._toast(`已下载 ${r.name}`);
    });
  }

  /** 打开转换面板；useCurrent=true 时使用当前编辑文档作为输入 */
  openConvertPanel(useCurrent = false) {
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (useCurrent && !tab) {
      this._toast("请先打开一个文档，或在转换中心选择文件", 3500);
    }
    this.convertState = {
      sourceName: null, sourceData: null, sourceFormat: null,
      useCurrent: false, result: null,
    };
    const fromSel = document.getElementById("convert-from");
    const sourceEl = document.getElementById("convert-source");
    const resultEl = document.getElementById("convert-result");
    resultEl.classList.add("hidden");
    this._setConvertStatus("");

    if (useCurrent && tab) {
      if (this.editor.editingBlock) this.editor.commitBlockEdit();
      this.convertState.useCurrent = true;
      this.convertState.sourceFormat = "markdown";
      this.convertState.sourceName = tab.name;
      sourceEl.textContent = `当前文档：${tab.name}`;
      fromSel.value = "markdown";
      fromSel.disabled = true;
    } else {
      sourceEl.textContent = "未选择文件";
      fromSel.disabled = false;
    }
    this._updateConvertOptions();
    document.getElementById("convert-modal").classList.remove("hidden");
  }

  /** 设置待转换文件，自动识别格式 */
  async _setConvertSource(file) {
    const fmt = detectFormat(file.name);
    if (!fmt) {
      this._setConvertStatus(`不支持的文件格式「.${extOf(file.name)}」。可转换：Markdown / PDF（含扫描件）/ Word(.docx) / HTML / 图片(OCR)。`, "error");
      return;
    }
    try {
      const data = await file.arrayBuffer();
      this.convertState.sourceName = file.name;
      this.convertState.sourceData = data;
      this.convertState.sourceFormat = fmt;
      this.convertState.useCurrent = false;
      this.convertState.result = null;
      document.getElementById("convert-source").textContent = file.name;
      const fromSel = document.getElementById("convert-from");
      fromSel.disabled = false;
      fromSel.value = fmt;
      document.getElementById("convert-result").classList.add("hidden");
      this._updateConvertOptions();
      this._setConvertStatus(`已识别为 ${formatLabel(fmt)}，请选择目标格式。`);
    } catch (e) {
      this._setConvertStatus(`读取文件失败：${friendlyError(e)}`, "error");
    }
  }

  /** 根据源格式禁用不支持的目标格式 */
  _updateConvertOptions() {
    const from = document.getElementById("convert-from").value;
    const toSel = document.getElementById("convert-to");
    for (const opt of toSel.options) opt.disabled = !canConvert(from, opt.value) || opt.value === from;
    if (toSel.value === from || !canConvert(from, toSel.value)) {
      const first = Array.from(toSel.options).find((o) => !o.disabled);
      if (first) toSel.value = first.value;
    }
    // 版式保真只对 PDF → Word 有意义
    const fidelityRow = document.getElementById("convert-fidelity-row");
    if (fidelityRow) {
      fidelityRow.classList.toggle("hidden", !(from === "pdf" && toSel.value === "word"));
    }
  }

  _setConvertStatus(msg, cls = "") {
    const el = document.getElementById("convert-status");
    el.textContent = msg || "";
    el.className = "convert-status" + (cls ? " " + cls : "");
  }

  /** 执行转换 */
  async _runConvert() {
    const from = document.getElementById("convert-from").value;
    const to = document.getElementById("convert-to").value;
    const st = this.convertState;
    if (!st) return;

    if (!st.useCurrent && !st.sourceData) {
      this._setConvertStatus("请先选择要转换的文件。", "error");
      return;
    }
    if (from === to) {
      this._setConvertStatus("源格式与目标格式相同，无需转换。", "error");
      return;
    }
    if (!canConvert(from, to)) {
      this._setConvertStatus(`不支持 ${formatLabel(from)} → ${formatLabel(to)} 的转换。`, "error");
      return;
    }

    const fidelity = from === "pdf" && to === "word" && !st.useCurrent
      && document.getElementById("convert-fidelity")?.checked !== false;
    const runBtn = document.getElementById("convert-run");
    runBtn.disabled = true;
    this._setConvertStatus(
      fidelity
        ? "正在按原 PDF 版式逐页渲染，页面较多时可能需要几分钟…"
        : from === "image" || from === "pdf"
          ? "正在转换（扫描件会自动走 OCR，首次加载约 24MB 识别资源，之后会缓存）…"
          : "正在转换，请稍候…"
    );

    try {
      const base = (st.sourceName || "文档").replace(/\.[^.]+$/, "");
      const progress = (p) => this._setConvertStatus(
        `${fidelity ? "渲染中" : from === "image" ? "OCR 识别中" : "解析中"}… ${Math.round(p * 100)}%`
      );
      let md = "";
      let blob = null;
      let name = base + ".md";
      let preview = "";
      let ir = null;
      // pdfjs 会 detach ArrayBuffer，每次调用都给一份独立副本
      const pdfBytes = () => new Uint8Array(toUint8Array(st.sourceData));

      // 输入预处理：PDF→Word 走 IR 直连以保留表格/列表结构，其余统一先转 Markdown
      if (!fidelity && from === "pdf" && to === "word" && !st.useCurrent) {
        try {
          ir = await pdfToIR(pdfBytes(), progress);
        } catch (e) {
          if (e?.code !== "NO_TEXT_LAYER") throw e;
          // 扫描件没有文本层，回退到 OCR 再生成 Word
          md = await ocrPdf(pdfBytes(), progress);
        }
      } else if (fidelity) {
        // 版式保真模式不解析文本层：在写 Word 时直接逐页渲染，见下方 to === "word" 分支
      } else if (st.useCurrent) {
        if (this.editor.editingBlock) this.editor.commitBlockEdit();
        md = this.editor.getContent();
      } else if (from === "markdown") {
        md = new TextDecoder("utf-8").decode(st.sourceData);
      } else {
        md = await fileToMarkdown(st.sourceData, st.sourceName, progress);
      }

      if (to === "word") {
        if (fidelity) {
          const pages = await pdfToPageImages(pdfBytes(), progress);
          blob = await pageImagesToDocx(pages);
          preview = `（已按原 PDF 版式生成 ${pages.length} 页图片，外观与原件一致；文字不可编辑）`;
        } else {
          blob = ir ? await irToDocx(ir) : await markdownToDocx(md, await this._collectDocxImages(md, st));
        }
        name = base + ".docx";
        preview = preview || "（Word 二进制文件，已生成，可直接下载）";
      } else {
        if (ir) md = irToMarkdown(ir);
        if (to === "markdown") {
          blob = textBlob(md);
        } else if (to === "html") {
          const full = await this._renderExportHtml({ name: base + ".md", content: md });
          blob = textBlob(full, "text/html;charset=utf-8");
          name = base + ".html";
          preview = "（HTML 文件已生成，包含完整样式与渲染后的公式/图表，可直接下载）";
        } else if (to === "epub") {
          blob = await this._exportEpub({ name: base + ".md", content: md });
          name = base + ".epub";
          preview = "（EPUB 电子书已生成，可直接下载）";
        } else if (to === "pdf") {
          // PDF 走浏览器打印管线：在打印对话框中选择"另存为 PDF"
          await this._printMarkdown(md, base);
          this._setConvertStatus("已打开打印窗口，请在对话框中选择「另存为 PDF」。", "success");
          runBtn.disabled = false;
          return;
        }
        // data URI 图片不塞进预览面板，否则几 MB 的 base64 会把界面卡住
        preview = preview || md.replace(/!\[([^\]]*)\]\(data:image\/[^)]+\)/g, "![$1](内嵌图片)");
      }

      st.result = { blob, name, text: md };
      document.getElementById("convert-preview").textContent = preview || "";
      document.getElementById("convert-result-meta").textContent = `${name} · ${(blob.size / 1024).toFixed(1)} KB`;
      document.getElementById("convert-save").disabled = false;
      document.getElementById("convert-open").disabled = false;
      document.getElementById("convert-result").classList.remove("hidden");
      this._setConvertStatus(`转换完成：${formatLabel(from)} → ${formatLabel(to)}`, "success");
    } catch (e) {
      console.error("转换失败", e);
      this._setConvertStatus(friendlyError(e), "error");
      document.getElementById("convert-result").classList.add("hidden");
    } finally {
      runBtn.disabled = false;
    }
  }

  /** 转换结果以 Markdown 标签打开（不关联原始二进制路径，避免覆盖） */
  _openConvertResult() {
    const r = this.convertState?.result;
    if (!r?.text) return;
    this.newTab(r.text, r.name.replace(/\.[^.]+$/, "") + ".md", null);
    document.getElementById("convert-modal").classList.add("hidden");
  }

  /** 拖入文件后自动识别格式并打开（非 Markdown 自动转换） */
  async _handleDroppedFiles(paths) {
    if (!paths || !paths.length) return;
    for (const p of paths) {
      const name = this._baseName(p);
      const fmt = detectFormat(name);
      if (!fmt) {
        this._toast(`已跳过不支持的文件：${name}`, 4000);
        continue;
      }
      try {
        if (fmt === "markdown") {
          const content = await api.readFile(p);
          this._openFileTab(content, name, p);
        } else {
          this._toast(`正在转换 ${name}…`, 4000);
          const bytes = await api.readFileBytes(p);
          const md = await fileToMarkdown(bytes, name);
          this.newTab(md, name.replace(/\.[^.]+$/, "") + ".md", null);
          this._toast(`已将 ${name} 转换为 Markdown 并打开`, 4000);
        }
      } catch (e) {
        console.warn("拖拽打开失败", e);
        this._toast(`打开「${name}」失败：${friendlyError(e)}`, 6000);
      }
    }
  }

  /** Web 版：弹出浏览器文件选择框，返回 File[] */
  _pickBrowserFiles(multiple = true) {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".md,.markdown,.mdx,.txt,.pdf,.docx,.html,.htm,.epub";
      input.multiple = multiple;
      input.style.display = "none";
      document.body.appendChild(input);
      let done = false;
      const finish = (files) => {
        if (done) return;
        done = true;
        input.remove();
        resolve(files);
      };
      input.addEventListener("change", () => finish(Array.from(input.files || [])));
      // 取消选择时 change 不触发，用 cancel 事件兜底（Chrome 113+）
      input.addEventListener("cancel", () => finish([]));
      input.click();
    });
  }

  /** Web 版：把浏览器 File 送进与桌面版相同的打开链路 */
  async _openBrowserFile(file) {
    const name = file.name;
    const fmt = detectFormat(name);
    if (!fmt) {
      this._toast(`不支持的文件格式：${name}`, 5000);
      return;
    }
    try {
      if (fmt === "markdown") {
        this._openFileTab(await file.text(), name, null);
      } else {
        this._toast(`正在转换 ${name}…`, 4000);
        const md = await fileToMarkdown(new Uint8Array(await file.arrayBuffer()), name);
        this.newTab(md, name.replace(/\.[^.]+$/, "") + ".md", null);
        this._toast(`已将 ${name} 转换为 Markdown 并打开`, 4000);
      }
    } catch (e) {
      console.warn("浏览器打开失败", e);
      this._toast(`打开「${name}」失败：${friendlyError(e)}`, 6000);
    }
  }

  /**
   * Web 版初始化：隐藏依赖本地文件系统的入口，装上整窗拖拽。
   * 桌面版不执行任何一条。
   */
  _initWebMode() {
    if (api.env.isTauri) return;
    // 依赖本地磁盘的功能在浏览器里没有对应能力，直接隐藏，避免点了报错
    // （自定义 CSS 走 localStorage，浏览器可用，保留）
    for (const id of ["btn-git", "btn-graph", "btn-publish"]) {
      document.getElementById(id)?.classList.add("hidden");
    }
    // 侧边栏文件树改为上传提示
    const tree = document.getElementById("file-tree");
    if (tree) {
      tree.innerHTML = `
        <div class="tree-guide">
          <div class="guide-icon">🌐</div>
          <div class="guide-text">Web 版直接拖入文件<br/>或点标题栏 📂 打开</div>
          <button class="guide-btn" id="guide-web-open">选择文件</button>
        </div>`;
      document.getElementById("guide-web-open")?.addEventListener("click", () => this.openFile());
    }
    // 整窗拖拽：编辑器内部（图片）与转换面板已 preventDefault/stopPropagation，这里只兜底
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", async (e) => {
      if (e.defaultPrevented) return;
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      e.preventDefault();
      for (const f of files) await this._openBrowserFile(f);
    });
  }

  /** 收集 Markdown 中可嵌入 Word 的图片（本地相对路径 / data URI） */
  async _collectDocxImages(md, st) {
    const map = new Map();
    const re = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    const srcs = Array.from(md.matchAll(re), (m) => m[1]);
    let base = "";
    if (st?.useCurrent) {
      const tab = this.tabs.find((t) => t.id === this.activeTabId);
      base = tab?.path ? tab.path.replace(/[\\/][^\\/]+$/, "") : "";
    }

    for (const src of srcs) {
      try {
        let bytes;
        if (/^data:image\//i.test(src)) {
          const b64 = src.split(",")[1];
          if (!b64) continue;
          const bin = atob(b64);
          bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        } else if (!base || /^[a-z]+:\/\//i.test(src)) {
          continue; // 文件模式无基准目录；远程 URL 不下载
        } else {
          const full = base.replace(/[\\/]+$/, "") + "/" + src.replace(/\\/g, "/");
          bytes = new Uint8Array(await api.readFileBytes(full));
        }

        const url = URL.createObjectURL(new Blob([bytes]));
        const img = new Image();
        try {
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = url;
          });
        } finally {
          URL.revokeObjectURL(url);
        }
        const iw = img.naturalWidth || 500;
        const ih = img.naturalHeight || 300;
        const scale = Math.min(1, 500 / iw);
        map.set(src, {
          data: bytes,
          width: Math.max(1, Math.round(iw * scale)),
          height: Math.max(1, Math.round(ih * scale)),
        });
      } catch {
        // 单张图片失败不影响整体转换，保留占位文本
      }
    }
    return map;
  }

  /** 打印 Markdown 为 PDF（浏览器打印对话框另存为 PDF） */
  async _printMarkdown(md, title) {
    const fullHtml = await this._renderExportHtml({ name: title + ".md", content: md });
    const w = window.open("", "_blank");
    if (!w) throw new ConvertError("请允许弹窗以导出 PDF", "POPUP_BLOCKED");
    w.document.write(fullHtml);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 800);
  }

  /** 切换源码/渲染模式 */
  toggleMode() {
    this.editor.toggleSourceMode();
    const btn = document.getElementById("btn-mode");
    if (this.editor.editing) {
      btn.textContent = "👁";
      btn.title = "切换到渲染模式";
      this._toast("源码模式");
    } else {
      btn.textContent = "📝";
      btn.title = "切换到源码模式";
      this._toast("渲染模式");
    }
    this._syncButtonStates();
  }

  _initFormatToolbar() {
    const toolbar = document.getElementById("format-toolbar");
    const toggle = document.getElementById("toolbar-toggle");
    const expand = document.getElementById("toolbar-expand");

    // 单一状态源：类名 + localStorage，避免内联样式与 MutationObserver 重复逻辑
    const setCollapsed = (collapsed) => {
      toolbar.classList.toggle("collapsed", collapsed);
      expand.classList.toggle("show", collapsed);
      localStorage.setItem("md-toolbar", collapsed ? "collapsed" : "open");
    };
    toggle.addEventListener("click", () => setCollapsed(true));
    expand.addEventListener("click", () => setCollapsed(false));
    setCollapsed(localStorage.getItem("md-toolbar") === "collapsed");

    toolbar.addEventListener("click", (e) => {
      const btn = e.target.closest(".ft-btn");
      if (btn) this._insertFormat(btn.dataset.fmt);
    });
  }

  /** 插入格式 markdown（适配双模式） */
  _insertFormat(fmt) {
    // 包裹型格式
    const wrapMap = {
      bold: ["**", "**"], italic: ["*", "*"], strike: ["~~", "~~"], code: ["`", "`"],
      link: ["[", "](url)"],
    };
    if (fmt in wrapMap) {
      const [before, after] = wrapMap[fmt];
      if (this.editor.editing) {
        this._wrapInEditor(before, after, "");
      } else {
        this.editor.applyWrapFormat(before, after);
      }
      return;
    }

    // 行首型格式
    const lineMap = {
      h1: "# ", h2: "## ", h3: "### ", h4: "#### ",
      ul: "- ", ol: "1. ", task: "- [ ] ", quote: "> ",
    };
    if (fmt in lineMap) {
      if (this.editor.editing) {
        this._insertAtLineStart(lineMap[fmt]);
      } else {
        this.editor.applyLineFormat(lineMap[fmt]);
      }
      return;
    }

    // 插入型格式
    const insertMap = {
      hr: "\n---\n",
      image: "![描述](url)",
      table: "\n| 列1 | 列2 |\n|---|---|\n| 内容 | 内容 |\n",
      codeblock: "\n```js\n\n```\n",
      math: "\n$$\n\n$$\n",
      mermaid: "\n```mermaid\ngraph TD\n  A-->B\n```\n",
    };
    if (fmt in insertMap) {
      this.editor.insertSnippet(insertMap[fmt]);
    }
  }

  /** 在编辑态源码中查找选中文本并选中 */
  _selectInEditor(text) {
    const ed = this.editor.root;
    const fullText = ed.textContent;
    const idx = fullText.indexOf(text);
    if (idx >= 0) {
      const textNode = ed.firstChild;
      if (textNode && textNode.nodeType === Node.TEXT_NODE) {
        const range = document.createRange();
        range.setStart(textNode, idx);
        range.setEnd(textNode, idx + text.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  }

  /** 在编辑态包裹选中文本 */
  _wrapInEditor(before, after, fallbackText) {
    const sel = window.getSelection();
    const ed = this.editor.root;
    if (sel && sel.rangeCount && !sel.isCollapsed && ed.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      const text = sel.toString();
      range.deleteContents();
      const node = document.createTextNode(before + text + after);
      range.insertNode(node);
      // 选中包裹后的原文部分（不含标记）
      const newRange = document.createRange();
      newRange.setStart(node, before.length);
      newRange.setEnd(node, before.length + text.length);
      sel.removeAllRanges();
      sel.addRange(newRange);
      this.editor.source = ed.textContent;
      this.editor.onChange(this.editor.source, true);
    } else {
      // 无选中文本：插入占位并选中占位词
      const placeholder = fallbackText || (after.startsWith("]") ? "描述" : "文本");
      this.editor.insertAtCursor(before + placeholder + after);
      // 选中占位词
      const r2 = window.getSelection();
      if (r2 && r2.rangeCount) {
        const textNode = ed.firstChild;
        if (textNode && textNode.nodeType === Node.TEXT_NODE) {
          const full = ed.textContent;
          const pi = full.lastIndexOf(placeholder);
          if (pi >= 0) {
            const nr = document.createRange();
            nr.setStart(textNode, pi);
            nr.setEnd(textNode, pi + placeholder.length);
            r2.removeAllRanges();
            r2.addRange(nr);
          }
        }
      }
    }
  }

  /** 在当前行首插入前缀 */
  _insertAtLineStart(prefix) {
    const ed = this.editor.root;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) {
      this.editor.insertAtCursor(prefix);
      return;
    }
    const range = sel.getRangeAt(0);
    // 找到当前行起始位置
    const textNode = ed.firstChild;
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
      this.editor.insertAtCursor(prefix);
      return;
    }
    const cursorOffset = range.startOffset;
    const fullText = textNode.textContent;
    // 向前找换行符
    let lineStart = fullText.lastIndexOf("\n", cursorOffset - 1);
    lineStart = lineStart < 0 ? 0 : lineStart + 1;
    // 在行首插入 prefix
    const newRange = document.createRange();
    newRange.setStart(textNode, lineStart);
    newRange.setEnd(textNode, lineStart);
    newRange.insertNode(document.createTextNode(prefix));
    // 光标移到 prefix 后
    const afterOffset = lineStart + prefix.length;
    newRange.setStart(textNode, afterOffset);
    newRange.setEnd(textNode, afterOffset);
    sel.removeAllRanges();
    sel.addRange(newRange);
    this.editor.source = ed.textContent;
    this.editor.onChange(this.editor.source, true);
  }

  /** 切换 Git 面板 */
  toggleGitPanel(open) {
    if (!api.env.isTauri) { this._toast("Git 面板需要桌面版（读取本地仓库）", 4000); return; }
    const panel = document.getElementById("git-panel");
    const willOpen = open !== undefined ? open : panel.classList.contains("hidden");
    panel.classList.toggle("hidden", !willOpen);
    if (willOpen) this.refreshGit();
  }

  /** 刷新 git 状态 */
  async refreshGit() {
    if (!this.currentDir) {
      this._toast("请先选择工作区目录");
      return;
    }
    try {
      const branch = await api.gitBranch(this.currentDir);
      document.getElementById("git-branch").textContent = `分支: ${branch || "main"}`;
      // 加载 remote URL
      const remote = await api.gitGetRemote(this.currentDir);
      document.getElementById("git-remote-url").value = remote || localStorage.getItem("md-git-remote") || "";
    } catch (e) {
      // 非 git 仓库：显示引导初始化
      document.getElementById("git-branch").textContent = '分支: 未初始化（点击下方「初始化」按钮）';
      document.getElementById("git-files").innerHTML = `<div class="search-empty">该目录尚未初始化 Git 仓库<br>请在下方"仓库配置"区域点击"初始化"按钮</div>`;
      document.getElementById("git-remote-url").value = localStorage.getItem("md-git-remote") || "";
      return;
    }
    // 变更文件
    try {
      const files = await api.gitStatus(this.currentDir);
      const box = document.getElementById("git-files");
      if (files.length === 0) {
        box.innerHTML = '<div class="search-empty">工作区干净，无变更</div>';
      } else {
        box.innerHTML = "";
        for (const f of files) {
          const item = document.createElement("div");
          item.className = "git-file-item";
          const badgeText = f.status[0].toUpperCase();
          item.innerHTML = `<span class="git-badge ${f.status}">${badgeText}</span><span class="git-file-path" title="${escapeHtml(f.path)}">${escapeHtml(f.path)}</span>`;
          item.addEventListener("click", () => this.gitAddFiles([f.path]));
          box.appendChild(item);
        }
      }
    } catch (e) {
      document.getElementById("git-files").innerHTML = `<div class="search-empty">状态获取失败</div>`;
    }
    // 提交历史
    try {
      const log = await api.gitLog(this.currentDir, 15);
      const logBox = document.getElementById("git-log");
      logBox.innerHTML = "";
      for (const c of log) {
        const item = document.createElement("div");
        item.className = "git-log-item";
        item.innerHTML = `<div class="git-log-msg">${escapeHtml(c.message)}</div><div class="git-log-meta">${escapeHtml(c.author)} · ${escapeHtml(c.date)}</div>`;
        logBox.appendChild(item);
      }
    } catch (e) {
      /* 忽略 */
    }
  }

  /** 暂存指定文件 */
  async gitAddFiles(paths) {
    try {
      await api.gitAdd(this.currentDir, paths);
      this._toast(`已暂存 ${paths.length} 个文件`);
      this.refreshGit();
    } catch (e) {
      alert("暂存失败: " + e);
    }
  }

  /** 全部暂存 */
  async gitStageAll() {
    await this.gitAddFiles(["."]);
  }

  /** 提交 */
  async gitCommit() {
    const msg = document.getElementById("git-message").value.trim();
    if (!msg) {
      this._toast("请输入提交信息");
      return;
    }
    try {
      await api.gitCommit(this.currentDir, msg);
      document.getElementById("git-message").value = "";
      this._toast("提交成功");
      this.refreshGit();
    } catch (e) {
      alert("提交失败: " + e);
    }
  }

  /** 推送 */
  async gitPush() {
    this._toast("推送中...");
    try {
      await api.gitPush(this.currentDir);
      this._toast("推送成功");
      this.refreshGit();
    } catch (e) {
      alert("推送失败: " + e + "\n（若网络受限，可用 gh 或 GitHub API 推送）");
    }
  }

  /** 保存/设置 remote URL */
  async gitSaveRemote() {
    const url = document.getElementById("git-remote-url").value.trim();
    if (!url) {
      this._toast("请输入远程仓库 URL");
      return;
    }
    localStorage.setItem("md-git-remote", url);
    try {
      await api.gitSetRemote(this.currentDir, url);
      this._toast("远程仓库已设置");
      this.refreshGit();
    } catch (e) {
      alert("设置 remote 失败: " + e);
    }
  }

  /** 初始化 git 仓库 */
  async gitInitRepo() {
    try {
      await api.gitInit(this.currentDir);
      this._toast("Git 仓库已初始化");
      this.refreshGit();
    } catch (e) {
      alert("初始化失败: " + e);
    }
  }

  /** 切换文档图谱 */
  toggleGraph(open) {
    if (!api.env.isTauri) { this._toast("文档图谱需要桌面版（扫描本地目录）", 4000); return; }
    const modal = document.getElementById("graph-modal");
    const willOpen = open !== undefined ? open : modal.classList.contains("hidden");
    modal.classList.toggle("hidden", !willOpen);
    if (willOpen) this.renderGraph();
  }

  /** 渲染关系图谱（圆周分布 + 连线） */
  async renderGraph() {
    const svg = document.getElementById("graph-svg");
    const empty = document.getElementById("graph-empty");
    if (!this.currentDir) {
      empty.textContent = "请先选择工作区目录";
      empty.style.display = "flex";
      return;
    }
    let data;
    try {
      data = await api.scanLinks(this.currentDir);
    } catch (e) {
      empty.textContent = "扫描失败: " + e;
      empty.style.display = "flex";
      return;
    }
    if (!data.nodes || data.nodes.length === 0) {
      empty.textContent = "工作区无 Markdown 文件，请选择含 .md 文件的目录";
      empty.style.display = "flex";
      svg.innerHTML = "";
      return;
    }
    empty.style.display = "none";
    const w = svg.clientWidth || 740;
    const h = svg.clientHeight || 460;
    const cx = w / 2, cy = h / 2;
    const r = Math.min(w, h) / 2 - 50;
    // 节点圆周分布
    const pos = {};
    data.nodes.forEach((n, i) => {
      const angle = (i / data.nodes.length) * Math.PI * 2;
      pos[n.id] = { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) };
    });
    let html = "";
    // 连线
    for (const e of data.edges) {
      const a = pos[e.source], b = pos[e.target];
      if (a && b) {
        html += `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="var(--accent-color)" stroke-width="1" opacity="0.4"/>`;
      }
    }
    // 节点
    for (const n of data.nodes) {
      const p = pos[n.id];
      html += `<circle cx="${p.x}" cy="${p.y}" r="6" fill="var(--accent-color)" stroke="var(--bg-content)" stroke-width="2" data-path="${escapeAttr(n.path)}" style="cursor:pointer"><title>${escapeHtml(n.id)}</title></circle>`;
      html += `<text x="${p.x}" y="${p.y - 10}" text-anchor="middle" font-size="11" fill="var(--text-color)">${escapeHtml(n.id.slice(0, 12))}</text>`;
    }
    svg.innerHTML = html;
    // 点击节点打开文件
    svg.querySelectorAll("circle").forEach((c) => {
      c.addEventListener("click", () => {
        const p = c.getAttribute("data-path");
        const name = p.split(/[\\\/]/).pop();
        this._openFromTree(p, name);
        this.toggleGraph(false);
      });
    });
  }

  /** 打开一键发布面板 */
  openPublishPanel() {
    if (!api.env.isTauri) { this._toast("一键发布需要桌面版（写入本地目录）", 4000); return; }
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (!tab) {
      this._toast("请先打开一个文档", 3000);
      return;
    }
    document.getElementById("publish-modal").classList.remove("hidden");
    this._renderPublishList();
  }

  /** 渲染发布平台列表 */
  _renderPublishList() {
    const defaults = [
      { name: "知乎", url: "https://zhuanlan.zhihu.com/write", adapt: "wechat" },
      { name: "微信公众号", url: "https://mp.weixin.qq.com/", adapt: "wechat" },
      { name: "语雀", url: "https://www.yuque.com/new", adapt: "normal" },
      { name: "掘金", url: "https://juejin.cn/editor/drafts/new?v=2", adapt: "normal" },
    ];
    let custom = [];
    try { custom = JSON.parse(localStorage.getItem("md-publish-platforms") || "[]"); } catch { /* ignore */ }
    const list = document.getElementById("publish-list");
    list.innerHTML = "";
    for (const p of [...defaults, ...custom]) {
      const item = document.createElement("div");
      item.className = "publish-item";
      const name = document.createElement("span");
      name.textContent = p.name;
      const note = document.createElement("small");
      note.textContent = p.url ? (p.adapt === "wechat" ? "微信适配 · 打开发布页" : "打开发布页") : "仅复制";
      item.append(name, note);
      item.addEventListener("click", () => this._publishToPlatform(p));
      list.appendChild(item);
    }
  }

  /** 复制适配内容并打开发布页 */
  async _publishToPlatform(p) {
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (!tab) return;
    try {
      const inner = await this._renderExportHtml(tab);
      const body = inner.match(/<body>([\s\S]*)<\/body>/)?.[1] || inner;
      const html = p.adapt === "wechat" ? this._inlineStyles(body) : body;
      await this._copyToClipboard(html, html.replace(/<[^>]+>/g, ""));
      document.getElementById("publish-modal").classList.add("hidden");
      this._toast(`已复制${p.name}适配内容`);
      if (p.url) setTimeout(() => window.open(p.url, "_blank"), 500);
    } catch (e) {
      this._toast(`发布准备失败：${e.message || e}`, 4000);
    }
  }

  /** 添加自定义发布平台（表单输入，替代 prompt） */
  _addPublishPlatform() {
    const name = document.getElementById("publish-name").value.trim();
    if (!name) {
      this._toast("请输入平台名称");
      return;
    }
    const url = document.getElementById("publish-url").value.trim();
    const adapt = document.getElementById("publish-wechat").checked ? "wechat" : "normal";
    let custom = [];
    try { custom = JSON.parse(localStorage.getItem("md-publish-platforms") || "[]"); } catch { /* ignore */ }
    custom.push({ name, url, adapt });
    localStorage.setItem("md-publish-platforms", JSON.stringify(custom));
    document.getElementById("publish-name").value = "";
    document.getElementById("publish-url").value = "";
    this._toast(`已添加平台「${name}」`);
    this._renderPublishList();
  }

  /** 微信适配：给元素加内联样式 */
  _inlineStyles(html) {
    // 通过 DOM 合并样式，避免字符串替换给已有 style 的元素生成重复属性
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    const rules = {
      H1: "font-size:22px;font-weight:bold;margin:1em 0 .5em",
      H2: "font-size:18px;font-weight:bold;margin:1em 0 .5em",
      H3: "font-size:16px;font-weight:bold;margin:1em 0 .5em",
      P: "margin:.6em 0;line-height:1.7",
      PRE: "background:#f6f8fa;padding:14px;border-radius:6px;overflow:auto;font-size:13px",
      BLOCKQUOTE: "border-left:4px solid #dfe2e5;padding:4px 16px;color:#666;margin:1em 0",
      CODE: "background:#f6f8fa;padding:2px 5px;border-radius:3px;font-size:.9em",
      IMG: "max-width:100%",
      A: "color:#4183c4",
    };
    for (const el of wrap.querySelectorAll("*")) {
      const rule = rules[el.tagName];
      if (!rule) continue;
      const prev = el.getAttribute("style");
      el.setAttribute("style", prev ? `${prev};${rule}` : rule);
    }
    return `<section style="font-size:15px;color:#303133">${wrap.innerHTML}</section>`;
  }

  /** 切换自定义 CSS 弹窗 */
  toggleCustomCss() {
    const modal = document.getElementById("css-modal");
    modal.classList.toggle("hidden");
    if (!modal.classList.contains("hidden")) {
      document.getElementById("css-editor").value = localStorage.getItem("md-customcss") || "";
      setTimeout(() => document.getElementById("css-editor").focus(), 50);
    }
  }

  /** 应用自定义 CSS */
  applyCustomCss() {
    const css = document.getElementById("css-editor").value;
    localStorage.setItem("md-customcss", css);
    this._injectCustomCss(css);
    document.getElementById("css-modal").classList.add("hidden");
    this._toast("自定义 CSS 已应用");
  }

  /** 重置自定义 CSS */
  resetCustomCss() {
    localStorage.removeItem("md-customcss");
    this._injectCustomCss("");
    document.getElementById("css-editor").value = "";
    this._toast("已重置为默认样式");
  }

  /** 启动加载自定义 CSS */
  _loadCustomCss() {
    const css = localStorage.getItem("md-customcss");
    if (css) this._injectCustomCss(css);
  }

  /** 注入/更新自定义 CSS style 标签 */
  _injectCustomCss(css) {
    let el = document.getElementById("custom-css");
    if (!el) {
      el = document.createElement("style");
      el.id = "custom-css";
      document.head.appendChild(el);
    }
    el.textContent = css || "";
  }

  _initImagePaste() {
    const ed = document.getElementById("editor");
    // 粘贴图片
    ed.addEventListener("paste", (e) => this._handlePasteImage(e));
    // 拖拽图片
    ed.addEventListener("drop", (e) => this._handleDropImage(e));
    ed.addEventListener("dragover", (e) => e.preventDefault());
  }

  /** 粘贴处理：检测剪贴板图片或表格数据（Excel/CSV） */
  async _handlePasteImage(e) {
    const items = e.clipboardData?.items;
    if (!items) return;
    // 1. 优先处理图片
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          await this._saveAndInsertImage(file);
          return;
        }
      }
    }
    // 2. 处理表格文本（Excel/Sheets 复制的，含 Tab 分隔的多行）
    const text = e.clipboardData?.getData("text/plain");
    if (text && this._looksLikeTable(text)) {
      const md = this._csvToMarkdownTable(text);
      if (md) {
        e.preventDefault();
        this.editor.insertAtCursor(md);
        this._toast("已转换为 Markdown 表格");
      }
    }
  }

  /** 判断文本是否像表格（多行多列 Tab 分隔） */
  _looksLikeTable(text) {
    const lines = text.trim().split(/\r?\n/);
    if (lines.length < 2) return false;
    // 至少 2 行含 Tab 或逗号，且列数一致
    const cols = lines.map((l) => (l.includes("\t") ? l.split("\t") : l.split(",")));
    if (cols.some((c) => c.length < 2)) return false;
    const first = cols[0].length;
    return cols.every((c) => c.length === first);
  }

  /** CSV/TSV 文本转 Markdown 表格 */
  _csvToMarkdownTable(text) {
    const lines = text.trim().split(/\r?\n/);
    const rows = lines.map((l) => (l.includes("\t") ? l.split("\t") : l.split(",")));
    if (rows.length < 2) return null;
    const cols = rows[0].length;
    const header = `| ${rows[0].map((c) => c.trim()).join(" | ")} |`;
    const sep = `| ${rows[0].map(() => "---").join(" | ")} |`;
    const body = rows.slice(1).map((r) => `| ${r.map((c) => c.trim()).join(" | ")} |`).join("\n");
    return `${header}\n${sep}\n${body}`;
  }

  /** 拖拽处理：检测图片文件 */
  async _handleDropImage(e) {
    if (!e.dataTransfer?.files) return;
    for (const file of e.dataTransfer.files) {
      if (file.type.startsWith("image/")) {
        e.preventDefault();
        await this._saveAndInsertImage(file);
      }
    }
  }

  /** 保存图片并插入 markdown 链接 */
  async _saveAndInsertImage(file) {
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (!tab) return;
    if (!tab.path) {
      this._toast("请先保存文件再插入图片");
      return;
    }
    const baseDir = tab.path.replace(/[\\/][^\\/]+$/, "");
    const ext = (file.name.match(/\.\w+$/) || [".png"])[0];
    const fileName = `img-${Date.now()}${ext}`;
    const data = new Uint8Array(await file.arrayBuffer());
    try {
      const relPath = await api.saveImage(baseDir, fileName, Array.from(data));
      if (relPath) {
        const md = `![${file.name || "图片"}](${relPath})`;
        this.editor.insertAtCursor(md);
        // 统一走内容变更回调，确保 tab.content 与编辑器 source 同步（否则自动保存会写回旧内容）
        this._onContentChange(this.editor.getContent(), true);
        this._toast("图片已保存到 assets 并插入");
      }
    } catch (e) {
      alert("保存图片失败: " + e);
    }
  }

  _initContextMenu() {
    const menu = document.getElementById("ctx-menu");
    // 右键唤起
    document.addEventListener("contextmenu", (e) => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
      // 仅在编辑区内唤起
      const ed = document.getElementById("editor");
      if (!ed.contains(sel.anchorNode)) return;
      e.preventDefault();
      menu.style.left = `${e.clientX}px`;
      menu.style.top = `${e.clientY}px`;
      menu.classList.remove("hidden");
    });
    // 点击菜单项
    menu.addEventListener("click", (e) => {
      const item = e.target.closest(".ctx-item");
      if (!item) return;
      const action = item.dataset.action;
      menu.classList.add("hidden");
      if (action && action.startsWith("fmt-")) {
        const fmt = action.slice(4);
        this._insertFormat(fmt);
      } else {
        this._doCopy(action);
      }
    });
    // 点别处关闭
    document.addEventListener("click", () => menu.classList.add("hidden"));
  }

  /** 根据选中内容执行复制 */
  async _doCopy(action) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const text = sel.toString();
    if (!text.trim()) return;

    if (action === "copy-text") {
      await this._copyToClipboard(text, text);
      this._toast("已复制纯文本");
      return;
    }

    // 提取选中范围的 HTML
    const container = document.createElement("div");
    container.appendChild(range.cloneContents());
    const html = container.innerHTML;

    if (action === "copy-html") {
      await this._copyToClipboard(html, text);
      this._toast("已复制 HTML");
    } else if (action === "copy-md") {
      // 从源码中定位与选中文本对应的 Markdown 块，而不是把渲染文本冒充源码
      const source = this.editor.getContent();
      const needle = text.trim().replace(/\s+/g, " ").slice(0, 24);
      let best = text;
      for (const part of source.split(/\n{2,}/)) {
        const plain = part.replace(/[#*`>\[\]()!~-]/g, "").replace(/\s+/g, " ").trim();
        if (plain.includes(needle) || needle.includes(plain.slice(0, 24))) {
          best = part.trim();
          break;
        }
      }
      await this._copyToClipboard(best, best);
      this._toast("已复制 Markdown 源码");
    }
  }

  /** 写入剪贴板（富文本 + 纯文本 fallback） */
  async _copyToClipboard(htmlOrText, plainText) {
    try {
      if (navigator.clipboard && window.ClipboardItem) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([htmlOrText], { type: "text/html" }),
            "text/plain": new Blob([plainText], { type: "text/plain" }),
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(plainText);
      }
    } catch {
      // 回退 execCommand
      const ta = document.createElement("textarea");
      ta.value = plainText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
  }

  /** 轻量提示（支持自定义时长） */
  _toast(msg, duration = 1500) {
    const info = document.getElementById("status-info");
    if (this._toastTimer) clearTimeout(this._toastTimer);
    info.textContent = msg;
    this._toastTimer = setTimeout(() => {
      this._toastTimer = null;
      this._updateStatus();
    }, duration);
  }

  async _loadInitialContent() {
    this._initSidebar();
    this._syncInitialUI();

    // Windows 把文件拖到 exe 图标上启动时，路径以命令行参数传入。
    // 这类"带文件启动"优先于会话恢复：用户明确要打开的就是这个文件，
    // 不能让上次的空白「未命名.md」把窗口占掉。
    let startupFiles = [];
    try { startupFiles = await api.getStartupFiles(); } catch { /* 旧版后端没有这个命令 */ }
    if (startupFiles.length) {
      await this._handleDroppedFiles(startupFiles);
      return;
    }

    const restored = await this._restoreSession();
    if (!restored) {
      // 仅首次启动显示欢迎页；之后即使会话为空也回空白文档，避免反复出现使用指南
      if (localStorage.getItem("md-session-seen") === "1") this.newTab("", "未命名.md");
      else this.newTab(WELCOME, "欢迎.md");
    }
  }

  // ============ 会话持久化：启动时恢复上次打开的文档 ============

  /** 防抖写入会话 */
  _persistSession() {
    if (this._sessionTimer) clearTimeout(this._sessionTimer);
    this._sessionTimer = setTimeout(() => this._writeSession(), 300);
  }

  /** 序列化当前标签列表。未修改的欢迎页不参与持久化 */
  _writeSession() {
    localStorage.setItem("md-session-seen", "1");
    const snap = {
      activeTabId: this.activeTabId,
      // 区分「用户主动关光标签」与「没有会话」，否则下次启动又会冒出未命名.md
      empty: this.tabs.length === 0,
      tabs: this.tabs
        .filter((t) => !(t.name === "欢迎.md" && !t.path && !t.dirty))
        .map((t) => ({ id: t.id, path: t.path, name: t.name, content: t.content, dirty: !!t.dirty })),
    };
    try {
      localStorage.setItem("md-session", JSON.stringify(snap));
    } catch {
      // 超出容量：有路径且未修改的标签不存内容，恢复时从磁盘读取
      snap.tabs = snap.tabs.map((t) => (t.path && !t.dirty ? { ...t, content: "" } : t));
      try { localStorage.setItem("md-session", JSON.stringify(snap)); } catch { /* 放弃持久化 */ }
    }
  }

  /** 恢复会话；无有效会话返回 false */
  async _restoreSession() {
    let snap;
    try { snap = JSON.parse(localStorage.getItem("md-session") || "null"); } catch { snap = null; }
    if (!snap || !Array.isArray(snap.tabs)) return false;
    if (!snap.tabs.length) {
      if (snap.empty !== true) return false;
      // 上次是用户主动关光了标签：保持无文档状态，不自动造一个未命名.md
      this.tabs = [];
      this.activeTabId = null;
      if (this.editor.editingBlock) this.editor.commitBlockEdit();
      if (this.editor.editing) this.editor.toggleSourceMode();
      this.editor.setContent("");
      document.getElementById("current-file-name").textContent = "无文档";
      if (api.env.isTauri) api.setWindowTitle("MD 编辑器");
      this._renderTabs();
      this._updateStatus();
      return true;
    }

    const tabs = [];
    for (const t of snap.tabs) {
      if (!t || typeof t.name !== "string") continue;
      let content = typeof t.content === "string" ? t.content : "";
      let dirty = !!t.dirty;
      if (t.path && !dirty) {
        // 从磁盘读取最新内容；磁盘不可读时退回缓存内容，缓存也没有则跳过
        try {
          content = await api.readFile(t.path);
        } catch {
          if (!content) continue;
        }
      }
      tabs.push({ id: t.id || ("tab-" + Math.random().toString(36).slice(2)), path: t.path || null, name: t.name, content, dirty, editor: null });
    }
    if (!tabs.length) return false;

    this.tabs = tabs;
    const active = tabs.find((t) => t.id === snap.activeTabId) || tabs[0];
    this._activateTab(active.id);
    if (tabs.length > 1) this._toast(`已恢复上次打开的 ${tabs.length} 个文档`);
    return true;
  }

  _syncInitialUI() {
    document.getElementById("sidebar").classList.toggle("collapsed", this.sidebarCollapsed);
    document.getElementById("outline").classList.toggle("collapsed", this.outlineCollapsed);
    // 应用主题
    const light = document.getElementById("theme-light");
    const dark = document.getElementById("theme-dark");
    // 构建版中 light.css 会合并进主样式、其 link 元素不存在，需容错
    if (light) light.disabled = this.theme === "dark";
    if (dark) dark.disabled = this.theme !== "dark";
    document.documentElement.setAttribute("data-theme", this.theme);
    this.editorEl.classList.toggle("typewriter", this.typewriter);
    this.editorEl.classList.toggle("focus-mode", this.focusMode);
    this._syncButtonStates();
  }

  /** 同步标题栏中有状态按钮的激活态 */
  _syncButtonStates() {
    const mark = (id, on) => document.getElementById(id)?.classList.toggle("active", !!on);
    mark("btn-theme", this.theme === "dark");
    mark("btn-outline", !this.outlineCollapsed);
    mark("btn-sidebar", !this.sidebarCollapsed);
    mark("btn-mode", !!this.editor?.editing);
    mark("btn-typewriter", this.typewriter);
    mark("btn-focus", this.focusMode);
  }

  async _initSidebar() {
    // Web 版没有本地文件树，走单独的引导
    if (!api.env.isTauri) {
      this._initWebMode();
      return;
    }
    // 有记忆目录则显示文件树，否则显示选择目录引导（无论是否 Tauri）
    const dir = this.currentDir;
    if (dir) {
      await this._refreshFileTree(dir);
    } else {
      this._showPickDirGuide();
    }
  }

  /** 显示选择目录引导 */
  _showPickDirGuide() {
    const tree = document.getElementById("file-tree");
    tree.innerHTML = "";
    const guide = document.createElement("div");
    guide.className = "tree-guide";
    guide.innerHTML = `
      <div class="guide-icon">📂</div>
      <div class="guide-text">尚未选择工作区目录</div>
      <button class="guide-btn" id="guide-pick-dir">选择文件夹</button>
    `;
    tree.appendChild(guide);
    document.getElementById("guide-pick-dir").addEventListener("click", () => this.pickWorkspaceDir());
  }

  /** 选择 Windows 工作区目录 */
  async pickWorkspaceDir() {
    // Web 版没有目录访问权限
    if (!api.env.isTauri) {
      this._toast("Web 版不支持打开本地文件夹，请直接拖入文件或点 📂 选择文件", 5000);
      return;
    }
    // 先弹文件选择对话框（可见 md 文件），选 md 文件后取其目录
    let dir = await api.pickDirViaFile();
    // 若用户取消文件选择，回退到文件夹选择对话框
    if (!dir) dir = await api.pickDirectory();
    if (!dir) return;
    this.currentDir = dir;
    localStorage.setItem("md-lastdir", dir);
    // 更换目录时自动展开侧边栏，确保文件树可见
    if (this.sidebarCollapsed) {
      this.sidebarCollapsed = false;
      document.getElementById("sidebar").classList.remove("collapsed");
      localStorage.setItem("md-sidebar", "open");
    }
    await this._refreshFileTree(dir);
  }

  async _refreshFileTree(dir) {
    const tree = document.getElementById("file-tree");
    try {
      const entries = await api.listDir(dir);
      tree.innerHTML = "";
      // 检查是否有 md 文件或子目录
      if (entries.length === 0) {
        tree.innerHTML = '<div class="search-empty">该目录无 Markdown 文件</div>';
        return;
      }
      // 顶部：目录名 + "更换目录"按钮
      const header = document.createElement("div");
      header.className = "tree-root-header";
      header.innerHTML = `
        <span class="tree-icon">📁</span>
        <span class="tree-name" title="${dir}">${this._baseName(dir)}</span>
        <button class="tree-change-dir" title="更换目录">⟳</button>
      `;
      header.querySelector(".tree-change-dir").addEventListener("click", (e) => {
        e.stopPropagation();
        this.pickWorkspaceDir();
      });
      tree.appendChild(header);
      this._renderTreeChildren(entries, tree, 1);
      // 若顶层无 md 文件（只有子目录），自动展开第一个子目录，让 md 立即可见
      const hasMdTop = entries.some((e) => !e.is_dir);
      if (!hasMdTop) {
        const firstDir = entries.find((e) => e.is_dir);
        if (firstDir) await this._expandTreeDir(firstDir, tree);
      }
    } catch (e) {
      tree.innerHTML = `<div class="tree-item">无法读取目录: ${e}</div>`;
    }
  }

  /** 展开文件树中的某个目录（模拟点击展开） */
  async _expandTreeDir(dirEntry, container) {
    try {
      const sub = await api.listDir(dirEntry.path);
      // 按 data-path 精确匹配对应 tree-item
      const items = container.querySelectorAll(".tree-children > .tree-item");
      for (const item of items) {
        if (item.dataset.path === dirEntry.path) {
          item.dataset.expanded = "1";
          this._renderTreeChildren(sub, item.parentElement, 2);
          break;
        }
      }
    } catch { /* 忽略 */ }
  }

  _renderTreeChildren(entries, parent, depth) {
    const ul = document.createElement("div");
    ul.className = "tree-children";
    for (const e of entries) {
      const item = document.createElement("div");
      item.className = "tree-item";
      item.dataset.path = e.path;
      item.style.paddingLeft = `${8 + depth * 16}px`;
      const icon = e.is_dir ? "📁" : (e.name.endsWith(".md") || e.name.endsWith(".markdown") ? "📝" : "📄");
      item.innerHTML = `<span class="tree-icon">${icon}</span><span class="tree-name">${e.name}</span>`;
      if (!e.is_dir) {
        item.addEventListener("click", () => this._openFromTree(e.path, e.name));
      } else {
        item.addEventListener("click", async () => {
          const expanded = item.dataset.expanded === "1";
          if (expanded) {
            item.dataset.expanded = "0";
            const next = item.nextElementSibling;
            if (next && next.classList.contains("tree-children")) next.remove();
          } else {
            item.dataset.expanded = "1";
            try {
              const sub = await api.listDir(e.path);
              this._renderTreeChildren(sub, item.parentElement, depth + 1);
            } catch (err) {
              /* 忽略 */
            }
          }
        });
      }
      ul.appendChild(item);
    }
    parent.appendChild(ul);
  }

  async _openFromTree(path, name) {
    try {
      const content = await api.readFile(path);
      this.newTab(content, name, path);
    } catch (e) {
      alert("打开失败: " + e);
    }
  }

  _baseName(p) {
    return p.split(/[\\\/]/).pop() || p;
  }

  /** 新建标签页 */
  newTab(content = "", name = "未命名.md", path = null) {
    if (typeof content !== "string") content = "";
    const id = "tab-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    const tab = { id, path, name, content, dirty: false, editor: null };
    this.tabs.push(tab);
    this._renderTabs();
    this._activateTab(id, content);
    // 首次真正打开外部文件时，移除未修改的欢迎页，避免用户误以为打开失败
    if (path && tab.name !== "欢迎.md") {
      const welcome = this.tabs.find((t) => t.name === "欢迎.md" && !t.path && !t.dirty);
      if (welcome) {
        this.tabs = this.tabs.filter((t) => t.id !== welcome.id);
        this._renderTabs();
      }
    }
    this._persistSession();
  }

  /** 激活标签 */
  _activateTab(id, content) {
    // 先提交块编辑，避免上一个标签的内容残留
    if (this.editor.editingBlock) this.editor.commitBlockEdit();
    if (this.editor.editing) this.editor.toggleSourceMode();
    this.activeTabId = id;
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    this.editor.setContent(content !== undefined ? content : tab.content);
    document.getElementById("current-file-name").textContent = tab.name + (tab.dirty ? " •" : "");
    // 同步窗口标题
    if (api.env.isTauri) {
      api.setWindowTitle(`${tab.name} - MD 编辑器`);
    }
    this._renderTabs();
    this._updateStatus();
    this._persistSession();
  }

  /** 关闭标签 */
  async closeTab(id) {
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const tab = this.tabs[idx];
    if (tab.dirty) {
      if (!confirm(`"${tab.name}" 有未保存的修改，确定关闭？`)) return;
    }
    this.tabs.splice(idx, 1);
    if (this.tabs.length === 0) {
      // 允许真正关掉最后一个标签。以前这里会自动 newTab("未命名.md")，
      // 导致空白未命名文档永远关不掉。
      this.activeTabId = null;
      if (this.editor.editingBlock) this.editor.commitBlockEdit();
      if (this.editor.editing) this.editor.toggleSourceMode();
      this.editor.setContent("");
      document.getElementById("current-file-name").textContent = "无文档";
      if (api.env.isTauri) api.setWindowTitle("MD 编辑器");
      this._toast("已关闭最后一个文档，点击 + 新建或打开文件");
    } else if (this.activeTabId === id) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)];
      this._activateTab(next.id);
    }
    this._renderTabs();
    this._updateStatus();
    this._persistSession();
  }

  /** 内容变化回调 */
  _onContentChange(content, dirty) {
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (tab) {
      tab.content = content;
      this._persistSession();
      if (dirty) {
        tab.dirty = true;
        document.getElementById("current-file-name").textContent = tab.name + " •";
        this._renderTabs();
        this._scheduleAutoSave();
      }
    }
    this._updateStatus();
  }

  /** 自动保存（防抖） */
  _scheduleAutoSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(async () => {
      const tab = this.tabs.find((t) => t.id === this.activeTabId);
      if (tab && tab.path && tab.dirty) {
        try {
          await api.writeFile(tab.path, tab.content);
          tab.dirty = false;
          document.getElementById("current-file-name").textContent = tab.name;
          this._renderTabs();
          this._persistSession();
        } catch (e) {
          this._toast(`自动保存失败：${e.message || e}`, 5000);
        }
      }
    }, 2000);
  }

  /** 打开文件（全格式：非 Markdown 自动转换为 Markdown 后打开） */
  async openFile() {
    // Web 版：没有本地文件系统权限，改用浏览器文件选择框
    if (!api.env.isTauri) {
      const files = await this._pickBrowserFiles();
      for (const f of files) await this._openBrowserFile(f);
      return;
    }
    const path = await api.openAnyFile();
    if (!path) return;
    try {
      const name = this._baseName(path);
      const fmt = detectFormat(name);
      if (!fmt) {
        this._toast(`不支持的文件格式：${name}`, 5000);
        return;
      }
      if (fmt === "markdown") {
        this._openFileTab(await api.readFile(path), name, path);
      } else {
        this._toast(`正在转换 ${name}…`, 4000);
        const md = await fileToMarkdown(await api.readFileBytes(path), name);
        this.newTab(md, name.replace(/\.[^.]+$/, "") + ".md", null);
        this._toast(`已将 ${name} 转换为 Markdown 并打开`, 4000);
      }
    } catch (e) {
      this._toast(`打开失败：${friendlyError(e)}`, 6000);
    }
  }

  /** 打开文件并以 Markdown 标签承载（记忆目录、去重） */
  _openFileTab(content, name, path, sourceFormat = "markdown") {
    // 强制同步：确保传入的是字符串内容，避免 invoke 返回异常对象时静默显示欢迎页
    if (typeof content !== "string") {
      this._toast(`文件内容读取异常（${typeof content}），请重试`, 5000);
      return;
    }
    // Web 版没有本地路径（path 为 null），不能据此推导目录
    const dir = path ? path.replace(/[\\/][^\\/]+$/, "") : "";
    if (dir) {
      this.currentDir = dir;
      localStorage.setItem("md-lastdir", dir);
    }
    const existing = path ? this.tabs.find((t) => t.path === path) : null;
    if (existing) {
      this._activateTab(existing.id, content);
      existing.content = content;
    } else {
      this.newTab(content, name, path);
    }
    // 二次校验：激活后确认编辑器源码与文件内容一致
    if (this.editor.getContent() !== content) {
      this.editor.setContent(content);
    }
    this._toast(`已打开 ${name}${sourceFormat !== "markdown" ? `（已从 ${formatLabel(sourceFormat)} 转换）` : ""}`, 2500);
  }

  /** 保存当前 */
  async saveCurrent() {
    // 保存前先提交块级编辑，确保 source 是最新
    if (this.editor.editingBlock) this.editor.commitBlockEdit();
    if (this.editor.editing) this.editor.toggleSourceMode();
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (!tab) return;
    // Web 版：浏览器不能写本地磁盘，改为下载 .md 文件
    if (!api.env.isTauri) {
      downloadBlob(textBlob(tab.content), tab.name);
      tab.dirty = false;
      document.getElementById("current-file-name").textContent = tab.name;
      this._renderTabs();
      this._persistSession();
      this._toast(`已下载 ${tab.name}`);
      return;
    }
    if (tab.path) {
      try {
        await api.writeFile(tab.path, tab.content);
        tab.dirty = false;
        document.getElementById("current-file-name").textContent = tab.name;
        if (api.env.isTauri) api.setWindowTitle(`${tab.name} - MD 编辑器`);
        this._renderTabs();
        this._persistSession();
      } catch (e) {
        alert("保存失败: " + e);
      }
    } else {
      // 另存为
      const path = await api.saveFile(tab.name);
      if (!path) return;
      try {
        await api.writeFile(path, tab.content);
        tab.path = path;
        tab.name = this._baseName(path);
        tab.dirty = false;
        document.getElementById("current-file-name").textContent = tab.name;
        if (api.env.isTauri) api.setWindowTitle(`${tab.name} - MD 编辑器`);
        this._renderTabs();
        this._persistSession();
      } catch (e) {
        alert("保存失败: " + e);
      }
    }
  }

  /** 导出当前文档：统一进入格式转换中心 */
  exportCurrent() {
    this.openConvertPanel(true);
  }

  /** 渲染完整 HTML（含 katex/mermaid）用于导出 */
  async _renderExportHtml(tab) {
    const { postRender } = await import("./postrender.js");
    const { text, placeholders } = extractInlineMath(tab.content);
    let html = parseMarkdown(text);
    html = restoreInlineMath(html, placeholders);
    const tmp = document.createElement("div");
    tmp.style.position = "fixed";
    tmp.style.left = "-9999px";
    tmp.style.top = "0";
    tmp.style.width = "820px";
    tmp.innerHTML = html;
    document.body.appendChild(tmp);
    await postRender(tmp);
    const inner = tmp.innerHTML;
    tmp.remove();
    const style = `body{max-width:820px;margin:auto;font-family:-apple-system,Segoe UI,'Microsoft YaHei',sans-serif;line-height:1.7;padding:32px;color:#303133}pre{background:#f6f8fa;padding:14px;border-radius:6px;overflow:auto}code{font-family:Consolas,monospace;font-size:.88em;background:#f6f8fa;padding:2px 5px;border-radius:3px}pre code{background:none;padding:0}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:6px 13px}th{background:#f6f8fa}blockquote{border-left:4px solid #dfe2e5;padding:4px 16px;color:#666;margin-left:0}img{max-width:100%}a{color:#4183c4}@page{size:A4;margin:18mm 16mm}@media print{body{padding:0;max-width:none;font-size:12pt}h1,h2,h3,h4{page-break-after:avoid}pre,table,blockquote{page-break-inside:avoid}img{max-width:100%;page-break-inside:avoid}a{text-decoration:none;color:inherit}}`;
    const title = escapeHtml(tab.name || "文档");
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>${title}</title><style>${style}</style></head><body>${inner}</body></html>`;
  }

  async _exportHtml(tab) {
    const fullHtml = await this._renderExportHtml(tab);
    const blob = new Blob([fullHtml], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = tab.name.replace(/\.(md|markdown|txt)$/, "") + ".html";
    a.click();
    URL.revokeObjectURL(url);
  }

  async _exportPdf(tab) {
    const fullHtml = await this._renderExportHtml(tab);
    const w = window.open("", "_blank");
    if (!w) {
      alert("请允许弹窗以导出 PDF");
      return;
    }
    w.document.write(fullHtml);
    w.document.close();
    w.focus();
    setTimeout(() => {
      w.print();
    }, 600);
  }

  /** 导出 Word（.docx，实际为 Word 兼容 HTML，扩展名 .doc） */
  async _exportDocx(tab) {
    const inner = await this._renderExportHtml(tab);
    // Word 能直接打开带 Office 命名空间的 HTML
    const docHtml = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="UTF-8"><title>${tab.name}</title></head><body>${inner.match(/<body>([\s\S]*)<\/body>/)?.[1] || inner}</body></html>`;
    const blob = new Blob([`\ufeff${docHtml}`], { type: "application/msword;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = tab.name.replace(/\.(md|markdown|txt)$/, "") + ".doc";
    a.click();
    URL.revokeObjectURL(url);
    this._toast("已导出 Word");
  }

  /** 导出 Epub（最小标准 epub 结构） */
  async _exportEpub(tab) {
    const JSZip = (await import("jszip")).default;
    const inner = await this._renderExportHtml(tab);
    const body = inner.match(/<body>([\s\S]*)<\/body>/)?.[1] || inner;
    const title = escapeHtml(tab.name.replace(/\.(md|markdown|txt)$/, ""));
    const zip = new JSZip();
    // mimetype（必须无压缩）
    zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
    // META-INF/container.xml
    zip.file("META-INF/container.xml", `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
    // OEBPS/content.opf
    zip.file("OEBPS/content.opf", `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>${title}</dc:title>
<dc:language>zh-CN</dc:language>
<dc:identifier id="bookid">md-editor-${Date.now()}</dc:identifier>
</metadata>
<manifest>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine toc="ncx"><itemref idref="ch1"/></spine>
</package>`);
    // OEBPS/toc.ncx
    zip.file("OEBPS/toc.ncx", `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="md-editor-${Date.now()}"/></head>
<navMap><navPoint id="np1" playOrder="1"><navLabel><text>${title}</text></navLabel><content src="ch1.xhtml"/></navPoint></navMap>
</ncx>`);
    // OEBPS/ch1.xhtml
    zip.file("OEBPS/ch1.xhtml", `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body>${body}</body></html>`);
    // 返回 Blob，由转换中心统一展示结果并下载
    return await zip.generateAsync({ type: "blob", mimeType: "application/epub+zip" });
  }

  /** 主题切换 */
  toggleTheme() {
    this.theme = this.theme === "light" ? "dark" : "light";
    const light = document.getElementById("theme-light");
    const dark = document.getElementById("theme-dark");
    // 构建版中 light.css 会合并进主样式、其 link 元素不存在，需容错
    if (light) light.disabled = this.theme === "dark";
    if (dark) dark.disabled = this.theme !== "dark";
    document.documentElement.setAttribute("data-theme", this.theme);
    localStorage.setItem("md-theme", this.theme);
    // 重新渲染 mermaid 以适配主题
    reinitMermaid();
    if (this.editor) {
      this.editor._render();
    }
    this._syncButtonStates();
  }

  /** 侧边栏 */
  toggleSidebar() {
    this.sidebarCollapsed = !this.sidebarCollapsed;
    document.getElementById("sidebar").classList.toggle("collapsed", this.sidebarCollapsed);
    localStorage.setItem("md-sidebar", this.sidebarCollapsed ? "closed" : "open");
    this._syncButtonStates();
  }

  /** 大纲 */
  toggleOutline() {
    this.outlineCollapsed = !this.outlineCollapsed;
    document.getElementById("outline").classList.toggle("collapsed", this.outlineCollapsed);
    localStorage.setItem("md-outline", this.outlineCollapsed ? "closed" : "open");
    this._syncButtonStates();
  }

  /** 大纲渲染 */
  _renderOutline(headings) {
    const list = document.getElementById("outline-list");
    if (!headings || headings.length === 0) {
      list.innerHTML = '<div class="outline-item" style="color:var(--text-secondary)">无标题</div>';
      return;
    }
    list.innerHTML = "";
    for (const h of headings) {
      const item = document.createElement("div");
      item.className = `outline-item h${h.level}`;
      item.textContent = h.text;
      item.addEventListener("click", () => {
        const el = document.getElementById(h.id);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      list.appendChild(item);
    }
  }

  /** 渲染标签栏 */
  _renderTabs() {
    const bar = document.getElementById("tab-bar");
    bar.innerHTML = "";
    for (const t of this.tabs) {
      const tab = document.createElement("div");
      tab.className = "tab" + (t.id === this.activeTabId ? " active" : "") + (t.dirty ? " dirty" : "");
      tab.innerHTML = `<span class="tab-dot"></span><span class="tab-name">${t.name}</span><span class="tab-close">✕</span>`;
      tab.addEventListener("click", (e) => {
        if (e.target.classList.contains("tab-close")) {
          this.closeTab(t.id);
        } else {
          this._activateTab(t.id);
        }
      });
      bar.appendChild(tab);
    }
    // 让活跃标签滚入视图（打开文件后可见当前页面）
    const active = bar.querySelector(".tab.active");
    if (active) active.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /** 状态栏 */
  _updateStatus() {
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    const content = tab ? tab.content : "";
    const charCount = content.length;
    const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
    document.getElementById("status-info").textContent = tab ? `${tab.name}${tab.dirty ? " · 未保存" : " · 已保存"}` : "就绪";
    document.getElementById("status-stats").textContent = `${charCount} 字 · ${wordCount} 词`;
    document.getElementById("status-format").textContent = this.editor?.editing ? "Markdown 源码" : "Markdown 渲染";
    this._updateCursor();
  }

  /** 更新光标行列（仅源码模式可精确定位） */
  _updateCursor() {
    const el = document.getElementById("status-cursor");
    if (!el) return;
    if (!this.editor?.editing) {
      el.textContent = "—";
      return;
    }
    const sel = window.getSelection();
    const root = this.editorEl;
    if (!sel || !sel.rangeCount || !root.contains(sel.anchorNode)) return;
    const range = sel.getRangeAt(0);
    const pre = range.cloneRange();
    pre.selectNodeContents(root);
    pre.setEnd(range.endContainer, range.endOffset);
    const lines = pre.toString().split("\n");
    el.textContent = `Ln ${lines.length}, Col ${lines[lines.length - 1].length + 1}`;
  }

  /** 全局快捷键 */
  _onGlobalKey(e) {
    // Esc 关闭任意打开的弹窗/面板
    if (e.key === "Escape") {
      const findPanel = document.getElementById("find-panel");
      if (findPanel && !findPanel.classList.contains("hidden")) {
        this.closeFindPanel();
        e.preventDefault();
        return;
      }
      for (const id of ["convert-modal", "publish-modal", "css-modal", "graph-modal", "search-panel", "git-panel", "ctx-menu"]) {
        const el = document.getElementById(id);
        if (el && !el.classList.contains("hidden")) {
          el.classList.add("hidden");
          e.preventDefault();
          return;
        }
      }
    }
    if (e.ctrlKey || e.metaKey) {
      // 格式快捷键（需编辑区有焦点）
      const edFocused = document.getElementById("editor").contains(document.activeElement) || document.activeElement.id === "editor";
      if (edFocused && !e.shiftKey) {
        switch (e.key.toLowerCase()) {
          case "b":
            e.preventDefault();
            this._insertFormat("bold");
            return;
          case "i":
            e.preventDefault();
            this._insertFormat("italic");
            return;
          case "k":
            e.preventDefault();
            this._insertFormat("link");
            return;
        }
      }
      switch (e.key.toLowerCase()) {
        case "n":
          e.preventDefault();
          this.newTab();
          break;
        case "o":
          e.preventDefault();
          this.openFile();
          break;
        case "s":
          e.preventDefault();
          this.saveCurrent();
          break;
        case "t":
          if (e.shiftKey) {
            e.preventDefault();
            this.toggleTheme();
          }
          break;
        case "f":
          e.preventDefault();
          if (e.shiftKey) this.toggleSearch();
          else this.toggleFindPanel();
          break;
        case "g":
          if (e.shiftKey) {
            e.preventDefault();
            this.toggleGitPanel();
          }
          break;
        case "j":
          if (e.shiftKey) { e.preventDefault(); this.toggleTypewriter(); }
          break;
        case "d":
          if (e.shiftKey) { e.preventDefault(); this.toggleFocusMode(); }
          break;
      }
    }
  }

  /** 切换全局搜索面板 */
  toggleSearch() {
    const panel = document.getElementById("search-panel");
    const willOpen = panel.classList.contains("hidden");
    panel.classList.toggle("hidden");
    if (willOpen) {
      setTimeout(() => document.getElementById("search-input").focus(), 50);
    }
  }

  /** 执行搜索（防抖） */
  _searchTimer = null;
  doSearch() {
    if (this._searchTimer) clearTimeout(this._searchTimer);
    this._searchTimer = setTimeout(async () => {
      const input = document.getElementById("search-input");
      const query = input.value.trim();
      const useRegex = document.getElementById("search-use-regex").checked;
      const results = document.getElementById("search-results");
      if (!query) {
        results.innerHTML = '<div class="search-empty">输入关键词搜索工作区内所有 Markdown 文件</div>';
        return;
      }
      if (!this.currentDir) {
        results.innerHTML = '<div class="search-empty">请先选择工作区目录</div>';
        return;
      }
      results.innerHTML = '<div class="search-empty">搜索中...</div>';
      try {
        const hits = await api.searchInDir(this.currentDir, query, useRegex);
        if (hits.length === 0) {
          results.innerHTML = '<div class="search-empty">未找到匹配项</div>';
          return;
        }
        results.innerHTML = "";
        const lq = query.toLowerCase();
        for (const hit of hits) {
          const item = document.createElement("div");
          item.className = "search-result-item";
          // 高亮匹配
          let hl = hit.text;
          if (!useRegex) {
            const idx = hl.toLowerCase().indexOf(lq);
            if (idx >= 0) {
              hl = escapeHtml(hl.slice(0, idx)) +
                "<mark>" + escapeHtml(hl.slice(idx, idx + query.length)) + "</mark>" +
                escapeHtml(hl.slice(idx + query.length));
            } else {
              hl = escapeHtml(hl);
            }
          } else {
            hl = escapeHtml(hl);
          }
          item.innerHTML = `<div class="search-result-file">${escapeHtml(hit.name)}:${hit.line}</div><div class="search-result-line">${hl}</div>`;
          item.addEventListener("click", () => this._openSearchHit(hit));
          results.appendChild(item);
        }
        results.innerHTML += `<div class="search-empty">${hits.length} 项匹配</div>`;
      } catch (e) {
        results.innerHTML = `<div class="search-empty">搜索失败: ${escapeHtml(String(e))}</div>`;
      }
    }, 300);
  }

  /** 点击搜索结果打开文件并跳转到匹配行 */
  async _openSearchHit(hit) {
    try {
      const content = await api.readFile(hit.path);
      this.newTab(content, hit.name, hit.path);
      // 关闭搜索面板
      document.getElementById("search-panel").classList.add("hidden");
      // 切到源码模式并定位到匹配行（渲染模式无法按行号定位）
      this.editor.goToLine(hit.line);
      this._toast(`已跳转至第 ${hit.line} 行`);
    } catch (e) {
      alert("打开失败: " + e);
    }
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// 启动
window.addEventListener("DOMContentLoaded", () => {
  window.__app = new App();
});
