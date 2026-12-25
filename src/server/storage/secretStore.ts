/**
 * 密钥加密存储（§10.2 S-01）
 * - 在 Electron 主进程中优先使用 safeStorage（Windows 上即 DPAPI，按当前用户加密）
 * - 纯 Node 环境（测试/开发服务）回退为 AES-256-GCM + 本地密钥文件 data/.secret（0600）
 * 密文首字节标记方案：'D' = safeStorage/DPAPI，'A' = AES-256-GCM
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

let cachedElectron: any | null | undefined;

function loadElectron(): any | null {
  if (cachedElectron !== undefined) return cachedElectron;
  try {
    // 避免打包工具静态解析 electron
    const req = typeof require === "function" ? require : null;
    if (req) {
      const mod = req("electron");
      if (mod && mod.safeStorage) {
        cachedElectron = mod;
        return cachedElectron;
      }
    }
  } catch {
    /* not in electron */
  }
  cachedElectron = null;
  return null;
}

export class SecretStore {
  private keyFile: string;
  private key: Buffer | null = null;

  constructor(dataDir: string) {
    this.keyFile = path.join(dataDir, ".secret");
  }

  private getAesKey(): Buffer {
    if (this.key) return this.key;
    try {
      if (fs.existsSync(this.keyFile)) {
        const raw = fs.readFileSync(this.keyFile, "utf8").trim();
        const buf = Buffer.from(raw, "hex");
        if (buf.length === 32) {
          this.key = buf;
          return buf;
        }
      }
    } catch {
      /* regenerate */
    }
    const key = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
    fs.writeFileSync(this.keyFile, key.toString("hex"), { encoding: "utf8", mode: 0o600 });
    this.key = key;
    return key;
  }

  encrypt(plain: string | null | undefined): Uint8Array | null {
    if (plain === null || plain === undefined || plain === "") return null;
    const electron = loadElectron();
    if (electron) {
      try {
        if (electron.safeStorage.isEncryptionAvailable()) {
          const buf: Buffer = electron.safeStorage.encryptString(plain);
          return Buffer.concat([Buffer.from("D"), buf]);
        }
      } catch {
        /* fallback to AES */
      }
    }
    const key = this.getAesKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([Buffer.from("A"), iv, tag, enc]);
  }

  decrypt(blob: Uint8Array | Buffer | null | undefined): string | null {
    if (!blob) return null;
    const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob as Uint8Array);
    if (buf.length < 2) return null;
    const scheme = String.fromCharCode(buf[0]);
    if (scheme === "D") {
      const electron = loadElectron();
      if (electron) {
        try {
          return electron.safeStorage.decryptString(buf.subarray(1));
        } catch {
          return null;
        }
      }
      return null;
    }
    if (scheme === "A") {
      try {
        const key = this.getAesKey();
        const iv = buf.subarray(1, 13);
        const tag = buf.subarray(13, 29);
        const data = buf.subarray(29);
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** API Key 掩码：前 4 后 4，长度 < 12 时全部 •（S-02） */
export function maskKey(plain: string | null | undefined): string {
  if (!plain) return "";
  if (plain.length < 12) return "•".repeat(Math.min(8, plain.length));
  return `${plain.slice(0, 4)}${"•".repeat(8)}${plain.slice(-4)}`;
}
