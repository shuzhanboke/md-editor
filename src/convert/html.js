// HTML → Markdown（用于 HTML 文件导入 / Word 内容转换）
import TurndownService from "turndown";
import { ConvertError } from "./converter.js";

/** 创建带 GFM 扩展的 turndown 实例 */
export function createTurndown() {
  const td = new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
    strongDelimiter: "**",
  });

  td.addRule("gfmTable", {
    filter: "table",
    replacement(_content, node) {
      const rows = Array.from(node.querySelectorAll("tr")).map((tr) =>
        Array.from(tr.children).map((c) => c.textContent.replace(/\|/g, "\\|").trim())
      );
      if (!rows.length) return "";
      const head = `| ${rows[0].join(" | ")} |`;
      const sep = `| ${rows[0].map(() => "---").join(" | ")} |`;
      const body = rows.slice(1).map((r) => `| ${r.join(" | ")} |`);
      return `\n\n${[head, sep, ...body].join("\n")}\n\n`;
    },
  });

  td.addRule("strikethrough", {
    filter: ["del", "s", "strike"],
    replacement: (content) => `~~${content}~~`,
  });

  return td;
}

/** HTML 字符串 → Markdown */
export function htmlToMarkdown(html) {
  if (!html || !String(html).trim()) return "";
  try {
    return createTurndown().turndown(String(html)) + "\n";
  } catch (e) {
    throw new ConvertError(`HTML 转换为 Markdown 失败：${e.message}`, "HTML_TO_MD_FAILED");
  }
}
