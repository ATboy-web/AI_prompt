/**
 * 生成免安装绿色包（ZIP）：把 electron-builder --dir 产物（release/win-unpacked）打成
 * PromptCraft-Portable-<version>-win-x64.zip，并在压缩包根目录写入 portable.mode 标记与使用说明。
 * 运行时自动识别为免安装版，数据保存到解压目录下的 PromptCraft-Data / PromptCraft-UserData。
 *
 * 用法：node scripts/make-portable-zip.mjs（在 npm run dist:portable-zip / dist:all 中调用）
 * 环境变量：PORTABLE_DIR 指定 win-unpacked 目录（默认 release/win-unpacked）
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const srcDir = path.resolve(root, process.env.PORTABLE_DIR || path.join("release", "win-unpacked"));
const outFile = path.join(root, "release", `PromptCraft-Portable-${version}-win-x64.zip`);

function dosDateTime(d = new Date()) {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0xf) << 5) | (d.getDate() & 0x1f),
  };
}

function collect(dir, rel = "") {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, ent.name);
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...collect(full, r));
    else if (ent.isFile()) out.push({ full, rel: r });
  }
  return out;
}

function computeCrc32(file) {
  const stat = fs.statSync(file);
  let crc = ~0;
  const fd = fs.openSync(file, "r");
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let pos = 0;
    while (pos < stat.size) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      for (let i = 0; i < n; i++) {
        crc ^= buf[i];
        for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
      }
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return ~crc >>> 0;
}

async function deflateToFile(srcFile, dstFile) {
  await new Promise((resolve, reject) => {
    const inp = fs.createReadStream(srcFile);
    const def = zlib.createDeflateRaw({ level: 6 });
    const out = fs.createWriteStream(dstFile);
    inp.on("error", reject);
    def.on("error", reject);
    out.on("error", reject);
    out.on("finish", resolve);
    inp.pipe(def).pipe(out);
  });
}

async function main() {
  if (!fs.existsSync(path.join(srcDir, "PromptCraft.exe"))) {
    throw new Error(`未找到免安装文件目录：${srcDir}/PromptCraft.exe（请先生成 --dir 产物）`);
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const zipRoot = `PromptCraft-Portable-${version}-win-x64`;

  const markerFile = path.join(srcDir, "portable.mode");
  const readmeFile = path.join(srcDir, "使用说明.txt");
  fs.writeFileSync(markerFile, `PromptCraft Portable ${version}\n`, "utf8");
  fs.writeFileSync(
    readmeFile,
    [
      `提示词工坊 PromptCraft v${version} 免安装（便携）版`,
      "",
      "1. 解压整个文件夹到任意可写目录（如 D:\\PromptCraft），双击 PromptCraft.exe 即可运行，无需安装。",
      "2. 本版数据默认保存在程序目录下的 PromptCraft-Data 与 PromptCraft-UserData，复制整个文件夹即可迁移或带到其他电脑。",
      "3. 如果程序目录不可写（只读介质或受保护目录），数据会自动回退到 %APPDATA%\\PromptCraft-Portable。",
      "4. 免安装版不支持自动更新，请手动下载新版本替换；如需开始菜单快捷方式与自动更新，请使用安装版（PromptCraft-Setup）。",
      "5. 关闭主窗口会最小化到系统托盘，请在托盘右键菜单选择“退出”以完全退出并释放数据目录。",
      "",
      "系统要求：Windows 10 1809 及以上 / Windows 11（64 位）。",
      "首次使用请在界面右上角「模型设置」中配置至少一套模型；详细步骤见安装版文档 docs/用户安装与使用说明.md。",
    ].join("\r\n"),
    "utf8",
  );

  const files = collect(srcDir);
  const rank = (rel) => (rel === "PromptCraft.exe" ? 0 : rel === "portable.mode" ? 1 : rel === "使用说明.txt" ? 2 : 3);
  files.sort((a, b) => rank(a.rel) - rank(b.rel) || a.rel.localeCompare(b.rel));

  const { time, date } = dosDateTime();
  const tmpDir = path.join(root, "release", ".tmp-portable-zip");
  fs.mkdirSync(tmpDir, { recursive: true });
  const fdOut = fs.openSync(outFile, "w");
  const centrals = [];
  let offset = 0;
  let count = 0;
  try {
    for (const f of files) {
      const name = Buffer.from(`${zipRoot}/${f.rel}`.replace(/\\/g, "/"), "utf8");
      const stat = fs.statSync(f.full);
      const crc = computeCrc32(f.full);

      const tmp = path.join(tmpDir, `part-${count}.bin`);
      await deflateToFile(f.full, tmp);
      let method = 8;
      let dataSize = fs.statSync(tmp).size;
      if (dataSize >= stat.size) {
        fs.copyFileSync(f.full, tmp);
        method = 0;
        dataSize = stat.size;
      }

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(dataSize, 18);
      local.writeUInt32LE(stat.size, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      fs.writeSync(fdOut, local);
      fs.writeSync(fdOut, name);

      const inFd = fs.openSync(tmp, "r");
      const buf = Buffer.allocUnsafe(1024 * 1024);
      try {
        let pos = 0;
        while (pos < dataSize) {
          const n = fs.readSync(inFd, buf, 0, Math.min(buf.length, dataSize - pos), pos);
          if (n <= 0) break;
          fs.writeSync(fdOut, buf, 0, n);
          pos += n;
        }
      } finally {
        fs.closeSync(inFd);
        fs.rmSync(tmp, { force: true });
      }

      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0x0800, 8);
      central.writeUInt16LE(method, 10);
      central.writeUInt16LE(time, 12);
      central.writeUInt16LE(date, 14);
      central.writeUInt32LE(crc, 16);
      central.writeUInt32LE(dataSize, 20);
      central.writeUInt32LE(stat.size, 24);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt16LE(0, 30);
      central.writeUInt16LE(0, 32);
      central.writeUInt16LE(0, 34);
      central.writeUInt16LE(0, 36);
      central.writeUInt32LE(0, 38);
      central.writeUInt32LE(offset, 42);
      centrals.push(central, name);
      offset += local.length + name.length + dataSize;
      count++;
      if (count % 40 === 0) console.log(`  已写入 ${count}/${files.length} 个文件…`);
    }
    const centralBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(count, 8);
    eocd.writeUInt16LE(count, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);
    fs.writeSync(fdOut, centralBuf);
    fs.writeSync(fdOut, eocd);
  } finally {
    fs.closeSync(fdOut);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    // 清理加入 srcDir 的标记与说明，保持 win-unpacked 干净
    fs.rmSync(markerFile, { force: true });
    fs.rmSync(readmeFile, { force: true });
  }
  const outStat = fs.statSync(outFile);
  console.log(`免安装绿色包已生成：${outFile}（${files.length} 个文件，${(outStat.size / 1024 / 1024).toFixed(1)} MB）`);
}

main().catch((e) => {
  console.error("生成免安装 ZIP 失败：", e);
  process.exit(1);
});
