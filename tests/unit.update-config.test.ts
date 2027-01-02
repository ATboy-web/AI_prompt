import test from "node:test";
import assert from "node:assert/strict";
import { isValidUpdateConfig, parseUpdateConfig } from "../src/shared/updateConfig";

test("自动更新配置解析：解析 app-update.yml 键值并校验 provider", () => {
  const gh = "provider: github\nowner: ATboy-web\nrepo: AI_prompt\nreleaseType: release\nupdaterCacheDirName: promptcraft-updater";
  const cfg = parseUpdateConfig(gh);
  assert.equal(cfg?.provider, "github");
  assert.equal(cfg?.owner, "ATboy-web");
  assert.equal(cfg?.repo, "AI_prompt");
  assert.equal(isValidUpdateConfig(gh), true);

  const quoted = 'provider: "generic"\nurl: "https://updates.example.com/releases"\n';
  // example.com 属于占位域名黑名单
  assert.equal(isValidUpdateConfig(quoted), false);
  const generic = "provider: generic\nurl: https://updates.my-company.cn/releases\n";
  assert.equal(isValidUpdateConfig(generic), true);
  assert.equal(parseUpdateConfig(generic)?.url, "https://updates.my-company.cn/releases");

  // 占位域名 / 本地地址 / 缺字段 / 空文本 / 不支持 provider 均应判定无效
  assert.equal(isValidUpdateConfig("provider: generic\nurl: https://updates.promptcraft.local/releases\n"), false);
  assert.equal(isValidUpdateConfig("provider: generic\nurl: http://127.0.0.1:8080/releases\n"), false);
  assert.equal(isValidUpdateConfig("provider: github\nowner: ATboy-web\n"), false);
  assert.equal(isValidUpdateConfig("provider: generic\n"), false);
  assert.equal(isValidUpdateConfig(""), false);
  assert.equal(isValidUpdateConfig("provider: s3\nbucket: demo\n"), false);
  assert.equal(parseUpdateConfig(""), null);
  assert.equal(parseUpdateConfig("# comment only\n"), null);
});
