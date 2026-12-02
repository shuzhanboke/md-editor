// 版面重建：把「带坐标的文本」还原成结构化块
// PDF 文本层与 OCR 都走这一套，保证两条链路排版结果一致。
//
// 两种入口：
//   1. entriesToBlocks(entries)  —— 只有散落的文本片段（PDF 文本层），先按 y 聚成行
//   2. linesToBlocks(lines)      —— 已经有行结构（OCR 自带行分析），直接分类合并
//
// line 结构：{ text, cols: string[], height, x0, x1, y, font }
//   cols 为按大间距切出的单元格文本，用于表格识别

/** 按 y 坐标聚类成行（y 越大越靠上），适用于 PDF 文本层 */
export function groupLines(entries, bodySize) {
  const sorted = [...entries].sort((a, b) => b.y - a.y || a.x - b.x);
  const tol = Math.max(2, bodySize * 0.45);
  const rows = [];
  let cur = [];
  let curY = null;

  for (const e of sorted) {
    if (curY === null || Math.abs(e.y - curY) <= tol) {
      cur.push(e);
      curY = curY === null ? e.y : (curY + e.y) / 2;
    } else {
      if (cur.length) rows.push(cur);
      cur = [e];
      curY = e.y;
    }
  }
  if (cur.length) rows.push(cur);

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const first = row[0];
    const last = row[row.length - 1];
    return {
      text: mergeText(row, bodySize),
      cols: splitColumns(row, bodySize),
      height: median(row.map((it) => it.h)),
      font: first.font || "",
      x0: first.x,
      x1: last.x + last.w,
      y: first.y,
    };
  });
}

/** 合并同一行的文本片段：中文之间不加空格，英文/数字按间距补空格 */
export function mergeText(items, bodySize) {
  let out = "";
  let prev = null;
  for (const it of items) {
    if (prev) {
      const gap = it.x - (prev.x + prev.w);
      const cjk = /[\u4e00-\u9fff]/.test(prev.text.slice(-1)) || /[\u4e00-\u9fff]/.test(it.text[0]);
      if (gap > bodySize * (cjk ? 0.75 : 0.3)) out += " ";
    }
    out += it.text;
    prev = it;
  }
  return normalizeText(out);
}

/** 规整文本：压缩空白，去掉中文排版里不该有的空格
 *  注意：中文之间用零宽断言而非「捕获 + 替换」，否则连续空格对会因重叠匹配漏掉
 *  （"数据 巡 检 报告" 若用 ([\u4e00-\u9fff])\s+([\u4e00-\u9fff]) 只能清掉一半）。 */
export function normalizeText(s) {
  let out = String(s || "").replace(/[\t \u3000]+/g, " ");
  out = out.replace(/(?<=[\u4e00-\u9fff]) (?=[\u4e00-\u9fff])/g, ""); // 汉字之间
  out = out.replace(/(?<=[\u4e00-\u9fff]) (?=[0-9A-Za-z])/g, ""); // 汉字 → 数字/字母
  out = out.replace(/(?<=[0-9A-Za-z]) (?=[\u4e00-\u9fff])/g, ""); // 数字/字母 → 汉字
  out = out.replace(/(?<=[\u4e00-\u9fff]) +(?=[-–—])/g, ""); // 中文后的破折号
  out = out.replace(/ (?=[，。；：、！？）】》」』”’:：%])/g, ""); // 标点前
  out = out.replace(/(?<=[（【《「『“‘]) /g, ""); // 标点后
  out = out.replace(/(?<=[，。；：、！？]) /g, ""); // 中文标点后
  out = out.replace(/(?<=[:：]) /g, ""); // 冒号后
  // OCR 常把中文分号识别成半角，夹在汉字之间时还原成全角
  out = out.replace(/(?<=[\u4e00-\u9fff]) *; *(?=[\u4e00-\u9fff])/g, "；");
  return out.trim();
}

/** 按较大的水平间距拆列，用于表格启发式识别 */
export function splitColumns(items, bodySize) {
  if (!items.length) return [];
  const cols = [];
  let cur = [items[0]];
  for (let i = 1; i < items.length; i++) {
    const last = cur[cur.length - 1];
    const gap = items[i].x - (last.x + last.w);
    if (gap > bodySize * 1.6) {
      cols.push(cur);
      cur = [items[i]];
    } else {
      cur.push(items[i]);
    }
  }
  cols.push(cur);
  return cols.map((c) => mergeText(c, bodySize)).filter(Boolean);
}

const BULLET = /^\s*(?:[•●▪◦·□■◆]\s*|[-–—]\s+)/;
// 有序列表：数字 + .) 、，后面不能紧跟数字，否则「10.21.31.120」这类 IP/版本号会被误判
const ORDERED = /^\s*(\d{1,3})\s*[.)、．]\s*(?!\d)/;
// 中文序号标题：一、二、 / （一）（二） / 第X章
const CN_HEADING = /^\s*(?:[一二三四五六七八九十]{1,3}\s*[、.．]|[（(][一二三四五六七八九十]{1,3}[）)]|第[一二三四五六七八九十百]+[章节部分])/;

/** 去掉行尾的「第 3 页 / 共 5 页」这类页码残留 */
function stripPageNo(text) {
  return text
    .replace(/[\s|｜]*第\s*\d+\s*页\s*[/／]\s*共\s*\d+\s*页\s*$/g, "")
    .replace(/[\s|｜]*[-–—]\s*\d+\s*[-–—]\s*$/g, "")
    .trim();
}

/** 单行分类 */
export function classifyLine(line, bodySize) {
  const text = stripPageNo(line.text);
  if (!text) return { type: "blank" };
  // 页码、页眉页脚里的「第 3 页 / 共 5 页」「- 3 -」对正文无意义，直接丢弃
  if (/^(第\s*\d+\s*页(\s*[/／]\s*共\s*\d+\s*页)?|[-–—]\s*\d+\s*[-–—]|\d+\s*[/／]\s*\d+)$/.test(text)) {
    return { type: "blank" };
  }
  // 孤立单字（「全」「丨」之类）基本是 OCR 噪声或装饰字符，正文不会只有一个字；
  // 但表格单元格里的「是 / 否 / 甲」是正常内容，不能丢
  if (text.length === 1 && !/[0-9A-Za-z]/.test(text) && !(line.cols && line.cols.length >= 2)) {
    return { type: "blank" };
  }
  const mono = /mono|courier|consolas|fixedsys/i.test(line.font);
  // 字号判断优先用词框高度（OCR 行框会被单元格内边距撑大）
  const ratio = (line.wordH || line.height) / bodySize;

  if (mono && text.length >= 2) return { type: "code-line", text };

  // 多列行（表格行）优先按文本处理：表格单元格的 bbox 常被边框撑高，
  // 若先判断字号会被误判成标题。
  if (line.cols && line.cols.length >= 2) {
    return { type: "text", text, cols: line.cols, x0: line.x0, x1: line.x1, y: line.y };
  }

  // 字号显著大于正文 → 标题。必须先于列表判断，
  // 否则「1. 报告摘要」这类编号标题会被当成有序列表。
  if (ratio > 1.3 && text.length <= 80) {
    const level = ratio >= 2 ? 1 : ratio >= 1.6 ? 2 : ratio >= 1.4 ? 3 : 4;
    return { type: "heading", level, text };
  }

  // 中文序号（一、／（二）／第三章）几乎必然是章节标题，
  // 有些 PDF 标题与正文同字号，只能靠这个形式特征识别。
  if (CN_HEADING.test(text) && text.length <= 40) {
    return { type: "heading", level: 2, text };
  }

  // 加粗短行（无句末标点）多为小标题
  if (/bold|heavy|black/i.test(line.font) && text.length <= 40 && !/[。；，,]$/.test(text)) {
    return { type: "heading", level: 3, text };
  }

  if (BULLET.test(text)) {
    return { type: "list", ordered: false, text: text.replace(BULLET, "").trim() };
  }
  if (ORDERED.test(text)) {
    return { type: "list", ordered: true, text: text.replace(ORDERED, "").trim() };
  }

  if (/^\s*[>》]\s?/.test(text)) {
    return { type: "quote", text: text.replace(/^\s*[>》]\s?/, "") };
  }

  return { type: "text", text, cols: line.cols, x0: line.x0, x1: line.x1, y: line.y };
}

/** 合并连续同类行为块；连续多列文本识别为表格 */
export function mergeBlocks(lines, bodySize) {
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const cur = lines[i];

    if (cur.type === "blank") { i++; continue; }

    if (cur.type === "heading") {
      blocks.push({ type: "heading", level: cur.level, text: cur.text });
      i++;
      continue;
    }

    if (cur.type === "list") {
      const items = [];
      let ordered = cur.ordered;
      while (i < lines.length && lines[i].type === "list" && lines[i].ordered === ordered) {
        items.push(lines[i].text);
        i++;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    if (cur.type === "code-line") {
      const buf = [];
      while (i < lines.length && lines[i].type === "code-line") {
        buf.push(lines[i].text);
        i++;
      }
      blocks.push({ type: "code", text: buf.join("\n") });
      continue;
    }

    if (cur.type === "quote") {
      const buf = [];
      while (i < lines.length && lines[i].type === "quote") {
        buf.push(lines[i].text);
        i++;
      }
      blocks.push({ type: "quote", text: buf.join("\n") });
      continue;
    }

    // text：先看是否能组成表格（连续 ≥2 行、列数一致且 ≥2 列）
    const tableRows = [];
    let j = i;
    while (j < lines.length && lines[j].type === "text" && lines[j].cols?.length >= 2) {
      tableRows.push(lines[j].cols);
      j++;
    }
    if (tableRows.length >= 2 && tableRows.every((r) => r.length === tableRows[0].length)) {
      blocks.push({ type: "table", rows: tableRows });
      i = j;
      continue;
    }

    // 单行多列（如「报告类型：月报　统计周期：…　生成时间：…」）不是表格：
    // 用全角空格保留单元格边界，避免被当成一整句粘连起来。
    if (cur.cols && cur.cols.length >= 2) {
      blocks.push({ type: "paragraph", text: cur.cols.join("\u3000") });
      i++;
      continue;
    }

    // 普通段落：合并连续文本行；行距过大时另起一段
    const buf = [];
    let prevLine = null;
    while (i < lines.length && lines[i].type === "text") {
      const ln = lines[i];
      if (prevLine && isParagraphBreak(prevLine, ln, bodySize)) break;
      buf.push(ln.text);
      prevLine = ln;
      i++;
    }
    blocks.push({ type: "paragraph", text: joinParagraph(buf) });
  }

  return blocks;
}

/** 行距明显大于正文行距 → 新段落；但上一行没写完（无句末标点）时仍要接着拼 */
function isParagraphBreak(prev, next, bodySize) {
  if (prev.y == null || next.y == null) return false;
  const tail = String(prev.text || "").trim().slice(-1);
  if (tail && !/[。！？；：!?;:…）】」』”’]/.test(tail)) return false;
  const gap = prev.y - next.y; // y 向上递增，上一行更大
  return gap > bodySize * 1.9;
}

export function joinParagraph(lines) {
  let out = "";
  for (const line of lines) {
    if (!out) { out = line; continue; }
    const prev = out.slice(-1);
    const next = line[0];
    const cjk = /[\u4e00-\u9fff]/.test(prev) || /[\u4e00-\u9fff]/.test(next);
    out += cjk ? line : " " + line;
  }
  return out.trim();
}

export function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** 出现最多的行高，用作正文字号基准（比中位数更抗表格/标题干扰） */
export function mode(values) {
  if (!values.length) return 0;
  const counts = new Map();
  for (const v of values) {
    const k = Math.round(v);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let best = 0;
  let bestN = -1;
  for (const [k, n] of counts) {
    if (n > bestN) { bestN = n; best = k; }
  }
  return best;
}

/** 已有行结构（OCR）→ blocks */
export function linesToBlocks(lines, bodySize) {
  if (!lines.length) return [];
  const size = bodySize || mode(lines.map((l) => l.height)) || 10;
  const classified = lines.map((line) => classifyLine(line, size));
  return mergeBlocks(classified, size);
}

/**
 * OCR 专用：先按列坐标把多列表格的「换行单元格」拼回同一行，再走通用 blocks 转换。
 * Tesseract 会把单元格内换行识别成独立行（日期/时间分行、长文本折成多行），
 * 若直接交给 linesToBlocks，表格会在第一行后断开，后续内容变成游离段落。
 */
export function ocrLinesToBlocks(lines, bodySize) {
  if (!lines.length) return [];
  const size = bodySize || mode(lines.map((l) => l.height)) || 10;
  const blocks = [];
  let pending = [];
  const flush = () => {
    if (!pending.length) return;
    blocks.push(...linesToBlocks(pending, size));
    pending = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const table = detectOcrTable(lines, i, size);
    if (!table) {
      pending.push(lines[i]);
      continue;
    }
    flush();
    blocks.push({ type: "table", rows: table.rows });
    i = table.end - 1; // 跳过已经并入表格的行
  }
  flush();
  return blocks;
}

/** OCR 词框按水平间隙聚成列，返回每列的 x 范围 */
function clusterWordsByGap(words, bodySize) {
  const sorted = [...(words || [])]
    .filter((w) => w && w.bbox)
    .sort((a, b) => a.bbox.x0 - b.bbox.x0);
  if (!sorted.length) return [];
  const groups = [];
  let cur = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const w = sorted[i];
    const last = cur[cur.length - 1];
    if (w.bbox.x0 - last.bbox.x1 > bodySize * 1.6) {
      groups.push(cur);
      cur = [w];
    } else {
      cur.push(w);
    }
  }
  groups.push(cur);
  return groups.map((g) => ({
    x0: Math.min(...g.map((w) => w.bbox.x0)),
    x1: Math.max(...g.map((w) => w.bbox.x1)),
  }));
}

function columnBounds(groups) {
  const bounds = [];
  for (let i = 0; i < groups.length - 1; i++) {
    bounds.push((groups[i].x1 + groups[i + 1].x0) / 2);
  }
  return bounds;
}

/** 把一行的词按表头列边界分配到各单元格；空单元格保留，避免列错位 */
function wordsToCells(words, bounds, minX, maxX, bodySize) {
  const cells = new Array(bounds.length + 1).fill("");
  for (const w of words || []) {
    if (!w?.bbox || !w.text?.trim()) continue;
    const cx = (w.bbox.x0 + w.bbox.x1) / 2;
    if (cx < minX - bodySize || cx > maxX + bodySize) continue;
    let idx = bounds.findIndex((b) => cx < b);
    if (idx < 0) idx = bounds.length;
    cells[idx] = joinCell(cells[idx], normalizeText(w.text));
  }
  return cells;
}

/** 单元格内多段文字拼接：数字/字母相邻时补空格，中文之间直接连上 */
function joinCell(a, b) {
  a = String(a || "");
  b = String(b || "");
  if (!a) return b;
  if (!b) return a;
  if (/[0-9A-Za-z%]$/.test(a) && /^[0-9A-Za-z]/.test(b)) return `${a} ${b}`;
  return a + b;
}

const OCR_PAGE_NO = /^第\s*\d+\s*页\s*[/／]\s*共\s*\d+\s*页$/;

/** 该行是否开启表格新行；否则视为上一行单元格内的换行 */
function isOcrTableRowStart(cells, current) {
  const first = String(cells[0] || "").trim();
  if (/^\d{1,4}$/.test(first) || /^(合计|总计|小计)$/.test(first)) return true;
  const filled = cells.filter((c) => String(c || "").trim()).length;
  if (filled >= 2 && first && current?.[0] && current[0] !== first) return true;
  return false;
}

/**
 * 从 start 行开始探测一张 ≥3 列的 OCR 表格。
 * 列边界先由表头词框给出，再用与表头左对齐的数据行修正（表头文字通常居中，
 * 仅按表头文字右边缘切列会把长单元格的尾部挤到下一列）。
 * 后续行即使只有一个词（如「08:24」）也按 x 坐标并入对应列。
 */
function detectOcrTable(lines, start, bodySize) {
  const header = lines[start];
  if (!header?.words?.length || !header.cols || header.cols.length < 3) return null;
  if (OCR_PAGE_NO.test(String(header.text || "").replace(/\s+/g, ""))) return null;

  const headerGroups = clusterWordsByGap(header.words, bodySize);
  if (headerGroups.length < 3) return null;

  // 1. 先收集这张表的候选行：遇到页码或明显行距断层就结束
  const candidates = [];
  for (let j = start; j < lines.length; j++) {
    const line = lines[j];
    if (j > start && OCR_PAGE_NO.test(String(line.text || "").replace(/\s+/g, ""))) break;
    if (
      j > start &&
      candidates.length &&
      line.y != null &&
      lines[j - 1].y != null &&
      lines[j - 1].y - line.y > bodySize * 6.5
    ) {
      break;
    }
    if (!line.words?.length) break;
    candidates.push(line);
  }
  if (candidates.length < 2) return null;

  // 2. 用「首列与表头左对齐」的数据行修正每列范围，长单元格才不会被切到下一列
  const groups = headerGroups.map((g) => ({ ...g }));
  const firstX = groups[0].x0;
  for (const line of candidates) {
    const lineMinX = Math.min(...line.words.map((w) => w.bbox?.x0 ?? Infinity));
    if (!Number.isFinite(lineMinX) || Math.abs(lineMinX - firstX) > bodySize * 1.5) continue;
    const gs = clusterWordsByGap(line.words, bodySize);
    if (gs.length !== groups.length) continue;
    gs.forEach((g, i) => {
      groups[i].x0 = Math.min(groups[i].x0, g.x0);
      groups[i].x1 = Math.max(groups[i].x1, g.x1);
    });
  }
  const bounds = columnBounds(groups);
  const minX = groups[0].x0;
  const maxX = groups[groups.length - 1].x1;

  // 3. 按修正后的列边界重组行：无首列值的行走入上一行对应单元格
  const rows = [];
  let current = null;
  let dataRows = 0;
  for (let k = 0; k < candidates.length; k++) {
    const line = candidates[k];
    const cells = wordsToCells(line.words, bounds, minX, maxX, bodySize);
    if (!cells.some((c) => String(c || "").trim())) break;

    if (k === 0 || isOcrTableRowStart(cells, current)) {
      current = cells.map((c) => String(c || "").trim());
      rows.push(current);
      if (k > 0) dataRows++;
    } else if (current) {
      for (let i = 0; i < current.length; i++) {
        current[i] = joinCell(current[i], cells[i]).trim();
      }
    }
  }

  // 只有表头没有数据的行序列不算表格，保留原样交给 linesToBlocks
  if (dataRows < 1 || rows.length < 2) return null;
  return { rows, end: start + candidates.length };
}

/** 散落片段（PDF 文本层）→ blocks */
export function entriesToBlocks(entries, bodySize) {
  if (!entries.length) return [];
  const size = bodySize || mode(entries.map((e) => e.h)) || 10;
  return linesToBlocks(groupLines(entries, size), size);
}

/**
 * 去掉跨页重复的页眉/页脚。
 * 判定条件：文本在「每页开头或结尾两行」的范围内出现，长度 ≤ 30 字，且至少出现在 2 页上。
 * 只裁剪页首/页尾连续命中的行，正文中间重复出现的短句不会被误删。
 * @param {Array<Array<object>>} pagesLines 每页的行数组
 * @returns {Array<Array<object>>}
 */
export function stripRunningLines(pagesLines) {
  if (!Array.isArray(pagesLines) || pagesLines.length < 2) return pagesLines;
  // 页码会逐页变化，比对时把数字统一成 #，这样「… 第3页/共5页」也能匹配上
  const key = (t) =>
    String(t || "")
      .replace(/[\s\u3000]/g, "")
      .replace(/\d+/g, "#");
  const counts = new Map();
  for (const lines of pagesLines) {
    const edges = new Set();
    for (const l of lines.slice(0, 2).concat(lines.slice(-2))) {
      const k = key(l.text);
      if (k && k.length <= 30) edges.add(k);
    }
    for (const k of edges) counts.set(k, (counts.get(k) || 0) + 1);
  }
  const running = new Set(
    [...counts].filter(([, n]) => n >= 2).map(([k]) => k)
  );
  if (!running.size) return pagesLines;
  return pagesLines.map((lines) => {
    let start = 0;
    let end = lines.length;
    while (start < end && running.has(key(lines[start].text))) start++;
    while (end > start && running.has(key(lines[end - 1].text))) end--;
    return lines.slice(start, end);
  });
}

/** IR → Markdown */
export function irToMarkdown(blocks) {
  // 空段落既不会输出，也会打断表格合并，先剔除
  const merged = mergeSplitTables(
    blocks.filter((b) => !(b.type === "paragraph" && !String(b.text || "").trim()))
  );
  const out = [];
  for (const b of merged) {
    switch (b.type) {
      case "heading":
        out.push(`${"#".repeat(Math.min(6, b.level))} ${b.text}`);
        break;
      case "paragraph":
        if (b.text) out.push(b.text);
        break;
      case "list":
        out.push(b.items.map((t, i) => `${b.ordered ? `${i + 1}.` : "-"} ${t}`).join("\n"));
        break;
      case "code":
        out.push("```\n" + b.text + "\n```");
        break;
      case "quote":
        out.push(b.text.split("\n").map((l) => "> " + l).join("\n"));
        break;
      case "image":
        if (b.src) out.push(`![${b.alt || "图片"}](${b.src})`);
        break;
      case "table": {
        const rows = b.rows;
        if (!rows.length) break;
        const header = `| ${rows[0].map(escapeCell).join(" | ")} |`;
        const sep = `| ${rows[0].map(() => "---").join(" | ")} |`;
        const body = rows.slice(1).map((r) => `| ${r.map(escapeCell).join(" | ")} |`);
        out.push([header, sep, ...body].join("\n"));
        break;
      }
      default:
        break;
    }
  }
  return out.join("\n\n").replace(/\n{4,}/g, "\n\n\n").trim() + "\n";
}

function escapeCell(s) {
  return String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/**
 * 表格跨页断开时（下一页重新出现同一表头），合并成一张表。
 * 只合并「相邻且表头完全一致」的情况，避免把两张不同表误并。
 */
function mergeSplitTables(blocks) {
  const out = [];
  const key = (row) => row.map((c) => String(c).replace(/\s+/g, "")).join("|");
  for (const b of blocks) {
    const prev = out[out.length - 1];
    if (
      b.type === "table" &&
      prev &&
      prev.type === "table" &&
      b.rows.length &&
      prev.rows.length &&
      b.rows[0].length === prev.rows[0].length &&
      key(b.rows[0]) === key(prev.rows[0])
    ) {
      prev.rows = prev.rows.concat(b.rows.slice(1));
      continue;
    }
    out.push(b.type === "table" ? { ...b, rows: b.rows.map((r) => [...r]) } : b);
  }
  return out;
}
