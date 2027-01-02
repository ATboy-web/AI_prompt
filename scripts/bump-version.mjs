/**
 * 统一升级版本号：一次性更新 package.json / package-lock.json / APP_VERSION / 关于页兜底版本 / README 与 docs 中的版本引用。
 * 用法：node scripts/bump-version.mjs 1.4.2
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const next = (process.argv[2] || "").replace(/^v/i, "");
if (!/^\d+\.\d+\.\d+$/.test(next)) {
  console.error("用法：node scripts/bump-version.mjs <x.y.z>");
  process.exit(2);
}
const pkgFile = path.join(root, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
const prev = pkg.version;
if (prev === next) {
  console.log(`版本已是 ${next}，无需修改`);
  process.exit(0);
}

function replaceAll(file, pairs) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) return;
  let s = fs.readFileSync(full, "utf8");
  let n = 0;
  for (const [a, b] of pairs) {
    if (s.includes(a)) {
      s = s.split(a).join(b);
      n++;
    }
  }
  if (n > 0) fs.writeFileSync(full, s, "utf8");
  console.log(`${n > 0 ? "更新" : "跳过"} ${file}（${n} 处）`);
}

pkg.version = next;
fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + "\n", "utf8");
const lockFile = path.join(root, "package-lock.json");
if (fs.existsSync(lockFile)) {
  const lock = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  lock.version = next;
  if (lock.packages?.[""]) lock.packages[""].version = next;
  fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2) + "\n", "utf8");
}

replaceAll("src/shared/constants.ts", [
  [`export const APP_VERSION = "${prev}";`, `export const APP_VERSION = "${next}";`],
  [`export const APP_VERSION = "${prev.replace(/\\./g, "\\.")}";`, `export const APP_VERSION = "${next}";`],
]);
replaceAll("src/web/components/settings/AboutSection.tsx", [[`health?.version || "${prev}"`, `health?.version || "${next}"`]]);
replaceAll(".github/ISSUE_TEMPLATE/bug_report.yml", [[`placeholder: v${prev}`, `placeholder: v${next}`]]);
for (const file of ["README.md", "docs/用户安装与使用说明.md", "docs/需求梳理与实现对照.md", "docs/index.html"]) {
  replaceAll(file, [
    [`version-v${prev}`, `version-v${next}`],
    [`v${prev}`, `v${next}`],
    [`PromptCraft-Setup-${prev}`, `PromptCraft-Setup-${next}`],
    [`PromptCraft-Portable-${prev}`, `PromptCraft-Portable-${next}`],
  ]);
}
console.log(`版本已从 ${prev} 更新到 ${next}；请记得在 CHANGELOG.md 补充本次变更说明。`);
