// 版面重建规则的单元测试（纯 Node，不需要浏览器）
// 覆盖：中文空白规整、表格识别、中文序号标题、页码剥离、跨页页眉去重、跨页表格合并
import {
  normalizeText,
  entriesToBlocks,
  linesToBlocks,
  stripRunningLines,
  irToMarkdown,
} from "../src/convert/layout.js";

let pass = 0;
let fail = 0;
const ok = (name, extra = "") => {
  pass++;
  console.log(`✓ ${name}${extra ? " " + extra : ""}`);
};
const bad = (name, extra = "") => {
  fail++;
  console.log(`✗ ${name}${extra ? " → " + extra : ""}`);
};
const eq = (name, got, want) => {
  if (got === want) ok(name);
  else bad(name, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
};

// 1. 空白与标点规整
eq("汉字之间的空格被清除", normalizeText("数据 巡 检 报告"), "数据巡检报告");
eq("标点后的空格被清除", normalizeText("78次， 完整完成68次"), "78次，完整完成68次");
eq("中文分号半角化还原", normalizeText("68次 ; 累计运行"), "68次；累计运行");

// 2. 由坐标片段重建表格
const tableEntries = [
  { text: "指标", x: 50, y: 100, w: 30, h: 10, font: "" },
  { text: "数值", x: 300, y: 100, w: 30, h: 10, font: "" },
  { text: "任务完成率", x: 50, y: 84, w: 60, h: 10, font: "" },
  { text: "87.2%", x: 300, y: 84, w: 35, h: 10, font: "" },
  { text: "检测成功率", x: 50, y: 68, w: 60, h: 10, font: "" },
  { text: "99.2%", x: 300, y: 68, w: 35, h: 10, font: "" },
];
const mdTable = irToMarkdown(entriesToBlocks(tableEntries, 10));
if (mdTable.includes("| 指标 | 数值 |") && mdTable.includes("| 任务完成率 | 87.2% |")) {
  ok("坐标片段识别为表格");
} else {
  bad("坐标片段识别为表格", mdTable.replace(/\n/g, "⏎").slice(0, 120));
}

// 3. 中文序号标题
const cnHeading = irToMarkdown(
  linesToBlocks([{ text: "二、实施准备", height: 10, x0: 0, x1: 80, y: 100 }], 10)
);
if (cnHeading.startsWith("## 二、实施准备")) ok("中文序号识别为标题");
else bad("中文序号识别为标题", cnHeading.trim());

// 4. IP / 版本号不被当成有序列表
const ipLine = irToMarkdown(
  linesToBlocks(
    [
      { text: "本手册以", height: 10, x0: 0, x1: 50, y: 100 },
      { text: "10.21.31.120为例，防止重启后 IP 变化。", height: 10, x0: 0, x1: 200, y: 86 },
    ],
    10
  )
);
if (!/^\s*1\.\s/m.test(ipLine) && ipLine.includes("10.21.31.120为例")) ok("IP 地址不被当成列表");
else bad("IP 地址不被当成列表", ipLine.trim().slice(0, 80));

// 5. 行尾页码剥离
const footer = irToMarkdown(
  linesToBlocks([{ text: "内部技术文档 | 工业机器人系统配置 第1页 / 共5页", height: 10, x0: 0, x1: 300, y: 20 }], 10)
);
if (!footer.includes("第1页")) ok("行尾页码被剥离");
else bad("行尾页码被剥离", footer.trim());

// 6. 跨页重复页眉（页码变化也算同一页眉）
const pages = [
  [{ text: "数据巡检报告" }, { text: "正文一" }, { text: "内部文档 第1页/共3页" }],
  [{ text: "数据巡检报告" }, { text: "正文二" }, { text: "内部文档 第2页/共3页" }],
];
const cleaned = stripRunningLines(pages);
if (cleaned[0].length === 1 && cleaned[0][0].text === "正文一" && cleaned[1][0].text === "正文二") {
  ok("跨页页眉页脚被去除");
} else {
  bad("跨页页眉页脚被去除", JSON.stringify(cleaned));
}

// 7. 跨页断开的表格合并（表头相同）
const pageA = linesToBlocks(
  [
    { text: "项目", height: 10, x0: 0, x1: 30, y: 100, cols: ["项目", "数值"] },
    { text: "甲", height: 10, x0: 0, x1: 30, y: 84, cols: ["甲", "1"] },
  ],
  10
);
const pageB = linesToBlocks(
  [
    { text: "项目", height: 10, x0: 0, x1: 30, y: 100, cols: ["项目", "数值"] },
    { text: "乙", height: 10, x0: 0, x1: 30, y: 84, cols: ["乙", "2"] },
  ],
  10
);
const merged = irToMarkdown([...pageA, ...pageB]);
const tableCount = (merged.match(/^\| --- /gm) || []).length;
if (tableCount === 1 && merged.includes("| 甲 | 1 |") && merged.includes("| 乙 | 2 |")) {
  ok("跨页表格合并为一张");
} else {
  bad("跨页表格合并为一张", merged.replace(/\n/g, "⏎").slice(0, 160));
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
