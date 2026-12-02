// 把 OCR 运行所需资源从 node_modules 复制到 Vite 的 publicDir（src/public）
// 目的：不依赖 CDN，线上/离线都能加载 worker、wasm 核心与中文/英文语言包。
// 由 package.json 的 prebuild / predev 钩子自动执行。
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const from = (p) => path.join(root, "node_modules", p);
const to = (p) => path.join(root, "src", "public", "ocr", p);

const copy = (src, dest) => {
  if (!fs.existsSync(src)) throw new Error(`OCR 资源缺失：${src}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  console.log(`  ${path.relative(root, dest)}  ${(fs.statSync(dest).size / 1024).toFixed(0)} KB`);
};

console.log("复制 OCR 资源到 src/public/ocr …");
copy(from("tesseract.js/dist/worker.min.js"), to("worker.min.js"));

for (const name of [
  "tesseract-core-lstm.wasm.js", "tesseract-core-lstm.wasm",
  "tesseract-core-simd-lstm.wasm.js", "tesseract-core-simd-lstm.wasm",
  "tesseract-core-relaxedsimd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm",
]) {
  copy(from(`tesseract.js-core/${name}`), to(`core/${name}`));
}

copy(from("@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz"), to("lang/chi_sim.traineddata.gz"));
copy(from("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"), to("lang/eng.traineddata.gz"));

// PDF CJK 字体映射表：缺少它会导致中文/韩文被提取成乱码或错误字形
const cmapDir = from("pdfjs-dist/cmaps");
let cmapCount = 0;
for (const name of fs.readdirSync(cmapDir)) {
  if (!name.endsWith(".bcmap")) continue;
  // CMap 要落在 public 根目录的 /pdfjs/cmaps/，不是 /ocr/ 子目录
  copy(path.join(cmapDir, name), path.join(root, "src", "public", "pdfjs", "cmaps", name));
  cmapCount++;
}
console.log(`  复制 CMap ${cmapCount} 个`);
console.log("完成。");
