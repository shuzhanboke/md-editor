# MD 编辑器

一款本地 Markdown 编辑器，灵感来自 Typora，所见即所得。基于 Tauri 2（Rust + Web）构建，轻量高性能。现已升级为**集中式多格式转换工具**，支持 Markdown / PDF / Word / HTML 之间的互转。

**在线版**：<https://md-editor.shuzhan.one> —— 同一份源码构建的 Web 静态站，打开即用，文件不上传。

## 两种形态

| | 桌面版（Tauri） | 在线版（Web 静态站） |
|---|---|---|
| 入口 | `release/md-editor.exe` | <https://md-editor.shuzhan.one> |
| 打开文件 | 系统对话框 / 拖入 / 文件树 | 选择文件 / 拖入（浏览器沙箱） |
| 保存 | 直接写回原路径 + 自动保存 | 下载 `.md` 文件 |
| 文件树 / Git 面板 / 文档图谱 / 一键发布 | 支持 | 隐藏（依赖本地文件系统） |
| 格式转换 | 支持 | 支持（全程在浏览器内完成） |

构建方式：`pnpm build` 产出 Web 站（`dist/`），`pnpm tauri build --no-bundle` 产出桌面版。

## 特性

- **即时渲染**：点击块进入源码编辑，移出立即渲染，Typora 式体验
- **完整 Markdown**：标题、加粗/斜体、行内代码、代码块语法高亮、表格、任务列表、引用块、有序/无序列表、链接、图片、水平线
- **数学公式**：行内 `$...$` 与块级 `$$...$$`，基于 KaTeX
- **图表**：Mermaid 流程图、时序图、甘特图等
- **多标签页**：同时编辑多个文件，dirty 标记，关闭确认
- **会话恢复**：启动时自动恢复上次打开的全部文档与活动标签，未保存内容原样保留；仅首次启动显示欢迎页
- **文件树侧边栏**：浏览本地目录，点击打开
- **目录大纲**：h1-h6 自动生成，点击跳转
- **主题**：浅色 / 暗色一键切换（Ctrl+Shift+T）
- **文件拖拽**：拖入 Markdown / PDF / Word / HTML / 图片文件自动识别并打开（非 Markdown 自动转换）；桌面版还可以把文件**直接拖到 exe 图标上启动**，应用会自动打开该文件，不会回到上次会话
- **自动保存**：编辑后防抖自动保存
- **格式转换中心**：统一的转换入口，支持 Word / PDF / HTML / EPUB 四种目标格式与清晰的失败提示
- **Typora 式编辑**：文档内查找替换（Ctrl+F）、打字机模式（Ctrl+Shift+J）、聚焦模式（Ctrl+Shift+D）、块拖拽排序
- Git 面板、文档图谱、全局搜索、一键发布、自定义 CSS

## 格式转换能力

### 支持矩阵

| 输入 ↓ / 输出 → | Markdown | Word (.docx) | PDF | HTML | EPUB |
| --- | :---: | :---: | :---: | :---: | :---: |
| **Markdown** | — | ✅ | ✅ | ✅ | ✅ |
| **PDF (.pdf)** | ✅ | ✅ | — | ✅ | ✅ |
| **Word (.docx)** | ✅ | — | ✅ | ✅ | ✅ |
| **HTML** | ✅ | ✅ | ✅ | — | ✅ |
| **图片 (PNG/JPG/WebP…)** | ✅（OCR） | ✅ | ✅ | ✅ | ✅ |

> 设计原则：所有可导入格式先统一为 Markdown，由编辑器接管后续编辑与导出；除"同格式互转"外，任意输入都能导出为 Markdown / Word / PDF / HTML / EPUB。

### 各方向的处理方式

1. **PDF → Markdown**：使用 `pdfjs-dist` 提取文本层以及每个文本片段的坐标、字号与字体名；按基线 y 聚类成行、按 x 排序合并文本，再按字号、加粗、中文序号（`一、`/`（二）`/`第三章`）推断标题层级，识别列表、引用、等宽代码块，并以列间距启发式识别表格。版面重建集中在 `src/convert/layout.js`，**PDF 文本层与 OCR 共用同一套规则**。另外会做三件"读起来才不别扭"的清理：
   - **跨页页眉页脚**：每页首尾两行里重复出现的短文本（比对时忽略页码数字）自动剔除；
   - **跨页断表**：下一页重复同一表头时合并回同一张表，不拆成两截；
   - **孤立单字**：OCR 噪声产生的单字行丢弃，表格单元格里的单字保留。
   
   **没有文本层时自动回退到 OCR**：直接复用 Tesseract 的行结构与词框坐标，走同一套版面重建规则，而不是把整页 OCR 成流水文本。最终输出 GFM Markdown。
2. **PDF → Word**：复用同一份中间表示（IR）**直接生成 .docx**，不经过 Markdown 中转，保留标题层级、列表、表格与代码块样式，还原度高于"PDF→MD→Word"。扫描件同样自动回退 OCR。
3. **PDF → HTML / EPUB**：先走上面的结构还原得到 Markdown，再复用编辑器的导出管线（marked + KaTeX + Mermaid / EPUB 打包），因此 PDF 里的标题层级与表格在 HTML、EPUB 中同样保留。
4. **图片/PDF → OCR**：`tesseract.js` 在浏览器/WebView 内识别中文+英文（chi_sim+eng），开启 `blocks` 输出保留行级 bbox 与词框。识别前会**把小图放大到约 2000px**（分辨率不足时表格线会被当成正文，整片单元格读成乱码），字号判断用**词框高度**而非行框高度（行框会被单元格内边距撑大），正文基准按行内词数加权取众数。图片直接识别；扫描版 PDF 逐页渲染为画布再识别，最多 30 页。Worker、WASM 核心与语言包全部随站点打包在 `/ocr/`（由 `scripts/copy-ocr-assets.mjs` 在 `prebuild`/`predev` 时生成），**不依赖 CDN，断网也能用**；Worker 单例复用，连续识别不重复初始化。
5. **Markdown → Word**：复用编辑器的 marked + KaTeX + Mermaid 渲染管线得到 HTML，再映射为 docx 段落。标题映射为 Word 标题样式，列表映射为项目符号/编号，表格保留表头底纹，代码块使用等宽字体与灰底。
6. **Markdown → PDF**：生成带 `@page A4` 与打印样式的完整 HTML，交给系统打印对话框输出；在对话框中选择"另存为 PDF"。
7. **Word → Markdown**：`mammoth` 提取 .docx 的语义结构（标题/列表/表格/图片），`turndown` 转换为 GFM Markdown。
8. **HTML ↔ Markdown**：`turndown` 负责 HTML→Markdown，`marked` 负责 Markdown→HTML。
9. **Markdown → EPUB**：生成标准 EPUB 2.0 结构（mimetype / container.xml / OPF / NCX / XHTML），用 `jszip` 打包。

### 依赖选择

| 依赖 | 用途 | 选择理由 |
| --- | --- | --- |
| `pdfjs-dist` | PDF 文本层与坐标解析 | Mozilla 官方实现，纯前端运行，无需安装外部程序；提供字号/字体元数据供结构推断 |
| `docx` | 生成真正的 .docx | 纯 JS 生成 OOXML，可精确控制标题样式、列表编号、表格底纹，优于旧版"HTML 改名 .doc"方案 |
| `mammoth` | .docx → HTML | 基于语义结构而非原始 XML，能过滤大量 Word 私有样式杂质 |
| `turndown` | HTML → Markdown | 可配置，支持 GFM 表格与删除线扩展 |
| `jszip` | EPUB 导出 | 既有依赖，维持原有能力 |
| `tesseract.js` | 图片 / 扫描件 OCR | WASM 引擎在浏览器内运行，文件不上传；worker / 核心 / 语言包本地自托管，不依赖 CDN |

> 未采用 pandoc / Python 等外部工具：本机无 pandoc，且外部依赖会破坏"单文件、免安装"的交付方式。

### 限制条件

- **PDF 文本层**：有文本层优先用坐标解析（还原度更高）；扫描件/纯图片 PDF 自动回退 OCR，最多 30 页，超页会明确提示拆分。
- **OCR 首次加载**：worker + WASM 核心 + 中英文语言包合计约 22MB，随站点本地提供，首次使用从本站加载后由浏览器缓存（不联网也能用）；识别速度取决于设备，单页约数秒。识别结果是纯文本，不还原原版式、表格结构或手写体。
- **加密 PDF 不支持**：需要密码的文档会提示"已加密或需要密码"。
- **PDF 结构还原是启发式的**：PDF 本质是固定布局的打印指令，标题/列表/表格基于字号与坐标推断；无框线表格、单元格内换行、合并单元格、多栏排版可能还原不佳。转换目标是"可编辑的结构"，不是像素级复刻。
- **OCR 同样有识别上限**：手写体、艺术字、极小字号、密集斜线/底纹背景识别率明显下降；表格里跨行合并的单元格会被拆成普通文字行。
- **Word 格式限制**：仅支持 `.docx`，旧版二进制 `.doc` 不支持；页眉页脚、批注、修订记录、域代码、VBA 宏、复杂合并单元格不保证还原。
- **富内容降级**：Mermaid 图表与 KaTeX 公式在 Word 中以源码/占位文本保留（无法映射为 docx 原生对象）。
- **PDF 导出依赖浏览器打印**：分页与页眉页脚由打印对话框决定，需在对话框中选择"另存为 PDF"。
- **图片**：Markdown 中的本地图片与 data URI 图片会尝试嵌入 Word；远程 URL 图片不下载，以占位文本保留。

## 交互与编辑逻辑优化

- **统一转换入口**：`🔄` 打开转换中心，`⤓` 直接以当前文档为输入进入转换中心；不再使用数字 prompt 选择导出格式。
- **拖拽即开**：拖入 PDF / Word / HTML 文件会自动识别格式、转换为 Markdown 并打开为标签页；转换产物不关联原二进制路径，避免保存时覆盖原文件；不支持的格式给出明确提示。
- **格式兼容矩阵**：选择源格式后，不支持的目标格式自动禁用，避免无效转换。
- **进度与错误提示**：大文件解析显示百分比进度；失败时按原因给出具体提示（加密、损坏、无文本层、格式不支持等）。
- **编辑器稳定性**：块与源码的映射改用渲染时标注的索引，避免重复文本导致块错位；未修改的块退出编辑时直接还原缓存的渲染内容，避免整篇重渲染；异步渲染期间屏蔽点击，防止误编辑。
- **弹窗交互统一**：所有面板支持 Esc 关闭；一键发布改为可视化面板选择，不再使用数字 prompt。
- **状态反馈**：状态栏显示光标行列（源码模式）、当前模式与字数；侧边栏/大纲/主题/模式按钮带激活态；窄窗口下标题栏文件名自动省略，不与按钮重叠。
- **数据可靠性**：自动保存失败改为明确提示；图片插入统一走内容变更回调，避免编辑器源码与标签内容不同步导致保存旧内容。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 新建 | Ctrl + N |
| 打开（全格式） | Ctrl + O |
| 保存 | Ctrl + S |
| 切换主题 | Ctrl + Shift + T |
| 查找替换（当前文档） | Ctrl + F |
| 全局搜索（工作区） | Ctrl + Shift + F |
| 打字机模式 | Ctrl + Shift + J |
| 聚焦模式 | Ctrl + Shift + D |
| Git 面板 | Ctrl + Shift + G |
| 加粗 / 斜体 / 链接 | Ctrl + B / I / K |

## 下载与使用

直接运行 `release/md-editor.exe` 即可，无需安装。

### 从源码构建

需要：Node.js 18+、Rust（含 MSVC C++ 工具链）、WebView2 Runtime。

```bash
pnpm install
pnpm build
pnpm tauri build
```

产物位于 `src-tauri/target/release/md-editor.exe`。前端构建产物在 `dist/`。

### 验证

```bash
pnpm build
pnpm vite preview --port 4173
node test/layout-test.mjs    # 版面重建规则单元测试，纯 Node，无需浏览器（9 项）
node test/convert-test.mjs   # 转换中心与界面端到端验证（17 项）
node test/typora-features.mjs  # 查找替换 / 三模式 / 块拖拽（11 项）
node test/session-restore.mjs  # 会话恢复（11 项）
node test/startup-files.mjs    # 拖到 exe 图标启动（模拟 Tauri 启动参数，6 项）
node test/close-last-tab.mjs   # 最后一个标签可关闭，不会自动生成未命名.md（8 项）
node test/ocr-test.mjs       # 图片与扫描件 OCR（9 项，首次跑需加载语言包）
```

## 技术栈

- **后端**：Rust + Tauri 2
- **前端**：原生 HTML/CSS/JS + Vite
- **Markdown**：marked
- **语法高亮**：highlight.js
- **数学**：KaTeX
- **图表**：Mermaid
- **PDF 解析**：pdfjs-dist
- **Word 生成/解析**：docx / mammoth
- **HTML 转 Markdown**：turndown
