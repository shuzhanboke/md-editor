// 版面重建规则的单元测试（纯 Node，不需要浏览器）
// 覆盖：中文空白规整、表格识别、中文序号标题、页码剥离、跨页页眉去重、跨页表格合并
import JSZip from "jszip";
import { pageImagesToDocx } from "../src/convert/word.js";
import {
  normalizeText,
  entriesToBlocks,
  linesToBlocks,
  ocrLinesToBlocks,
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

// 8. OCR 表格单元格内换行：日期/时间与长文本折行要并回同一行
const cell = (text, x0, x1) => ({ text, bbox: { x0, x1 } });
const ocrLines = [
  {
    text: "序号发生时间检测目标异常内容等级处理状态",
    words: [
      cell("序号", 136, 183), cell("发", 362, 386), cell("生", 395, 409),
      cell("时", 419, 438), cell("间", 440, 457), cell("检测", 589, 635),
      cell("目标", 646, 684), cell("异常", 815, 873), cell("内容", 872, 910),
      cell("等级", 1042, 1089), cell("处理", 1268, 1315), cell("状态", 1325, 1363),
    ],
    cols: ["序号", "发生时间", "检测目标", "异常内容", "等级", "处理状态"],
    height: 23, wordH: 23, x0: 136, x1: 1363, y: 760,
  },
  {
    text: "1 2026-09-20宇树Go2导航任务失败严重告警已审核",
    words: [
      cell("1", 136, 150), cell("2026-09-20", 364, 460), cell("宇树Go2", 590, 680),
      cell("导航任务失败", 815, 960), cell("严重告警", 1042, 1130), cell("已审核", 1268, 1330),
    ],
    cols: ["1", "2026-09-20", "宇树Go2", "导航任务失败", "严重告警", "已审核"],
    height: 23, wordH: 23, x0: 136, x1: 1330, y: 740,
  },
  {
    text: "08:24", words: [cell("08:24", 363, 424)], cols: ["08:24"],
    height: 18, wordH: 18, x0: 363, x1: 424, y: 720,
  },
  {
    text: "3 2026-09-17宇树Go2指令导航执行失一般告警已审核",
    words: [
      cell("3", 136, 150), cell("2026-09-17", 364, 460), cell("宇树Go2", 590, 680),
      cell("指令导航执行失", 815, 990), cell("一般告警", 1042, 1130), cell("已审核", 1268, 1330),
    ],
    cols: ["3", "2026-09-17", "宇树Go2", "指令导航执行失", "一般告警", "已审核"],
    height: 23, wordH: 23, x0: 136, x1: 1330, y: 620,
  },
  {
    text: "12:29败:[41747]定位",
    words: [
      cell("12:29", 364, 423), cell("败", 815, 843), cell(":", 841, 851),
      cell("[41747]", 854, 936), cell("定位", 945, 993),
    ],
    cols: ["12:29", "败:[41747]定位"], height: 23, wordH: 23, x0: 364, x1: 993, y: 600,
  },
  {
    text: "状态持续异常,超",
    words: [cell("状态持续异常", 815, 966), cell(",超", 967, 994)],
    cols: ["状态持续异常,超"], height: 23, wordH: 23, x0: 815, x1: 994, y: 580,
  },
  {
    text: "过309);定位状",
    words: [cell("过309);", 815, 930), cell("定位状", 945, 993)],
    cols: ["过309);定位状"], height: 23, wordH: 23, x0: 815, x1: 993, y: 560,
  },
  {
    text: "态持续异常,过",
    words: [cell("态持续异常", 815, 940), cell(",过", 967, 994)],
    cols: ["态持续异常,过"], height: 23, wordH: 23, x0: 815, x1: 994, y: 540,
  },
  {
    text: "30s)",
    words: [cell("30s)", 815, 860)],
    cols: ["30s)"], height: 23, wordH: 23, x0: 815, x1: 860, y: 520,
  },
  {
    text: "合计---3条",
    words: [
      cell("合计", 136, 183), cell("-", 364, 371), cell("-", 590, 597),
      cell("-", 817, 824), cell("3条", 1269, 1313),
    ],
    cols: ["合计", "-", "-", "-", "3条"], height: 23, wordH: 23, x0: 136, x1: 1313, y: 480,
  },
  {
    text: "第1页/共5页", words: [cell("第1页/共5页", 1339, 1472)],
    cols: ["第1页/共5页"], height: 18, wordH: 18, x0: 1339, x1: 1472, y: -100,
  },
];
const ocrTableMd = irToMarkdown(ocrLinesToBlocks(ocrLines, 23));
if (
  ocrTableMd.includes("| 2026-09-20 08:24 |") &&
  ocrTableMd.includes("指令导航执行失败:[41747]定位状态持续异常,超过") &&
  !ocrTableMd.includes("08:24 3 2026")
) {
  ok("OCR 表格换行单元格合并到同一行");
} else {
  bad("OCR 表格换行单元格合并到同一行", ocrTableMd.replace(/\n/g, "⏎").slice(0, 240));
}

// 9. 图片块输出到 Markdown，保证 PDF 内嵌图片不丢失
const imageMd = irToMarkdown([
  { type: "paragraph", text: "图注" },
  { type: "image", src: "data:image/png;base64,AAAA", alt: "第1页图片1", width: 100, height: 80 },
]);
if (imageMd.includes("![第1页图片1](data:image/png;base64,AAAA)")) ok("图片块写入 Markdown");
else bad("图片块写入 Markdown", imageMd.trim());

// 10. 版式保真：每页写入独立图片，除首页外每页带分页符
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=";
const fidelityBlob = await pageImagesToDocx([
  { src: pixel, width: 1200, height: 1600 },
  { src: pixel, width: 1200, height: 1600 },
]);
const fidelityZip = await JSZip.loadAsync(await fidelityBlob.arrayBuffer());
const docXml = await fidelityZip.file("word/document.xml").async("string");
const mediaCount = Object.keys(fidelityZip.files).filter((n) => n.startsWith("word/media/")).length;
const drawings = (docXml.match(/<w:drawing>/g) || []).length;
const breaks = (docXml.match(/w:pageBreakBefore/g) || []).length;
if (drawings === 2 && breaks === 1 && mediaCount >= 1) ok("版式保真页面写入 Word");
else bad("版式保真页面写入 Word", `drawings=${drawings} breaks=${breaks} media=${mediaCount}`);

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
