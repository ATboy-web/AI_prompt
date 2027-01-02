# 安全策略（Security Policy）

## 报告漏洞

如果你发现安全问题，请**不要**通过公开 Issue 披露细节，改用以下任一方式：

1. 通过本仓库的 GitHub Security Advisory（仓库 → Security → Report a vulnerability）私下提交；
2. 或通过仓库维护者公开的联系方式反馈，并尽量附上：影响版本、复现步骤、影响范围与（可选的）修复建议。

我们会在确认后尽快回复并评估修复时间，修复发布后会在 `CHANGELOG.md` 与 Release Notes 中说明（必要时申请 CVE）。

## 支持范围

- 仅对**当前最新发布版本**（`main` 分支与最新 GitHub Release）提供安全修复；
- 旧版本安装包（含 v1.3.x、v1.4.0）依赖的 `@fastify/static` 早于 10.1.2，存在已知安全公告，建议升级到 v1.4.1 及以上。

## 本项目的安全设计边界

- **本地优先**：服务仅监听 `127.0.0.1`，默认无账号/云同步；数据保存在本机数据目录（`app.db`）。
- **密钥保护**：模型与搜索的 API Key 使用系统加密（Windows DPAPI / 本机密钥）保存，界面与接口只返回掩码；对外 API 创建的 Key 只保存 `sha256` 哈希与前缀。
- **渲染安全**：Markdown 渲染禁用原始 HTML；链接仅允许 `http/https` 并附带 `noopener noreferrer`；页面启用 CSP。
- **抓取与搜索防护**：抓取仅允许 `https`（本地夹具测试用 `ALLOW_LOCAL_CRAWL`），拒绝内网/回环地址；搜索内容按不可信数据处理（过滤注入、去重、长度与 PII 脱敏）。
- **日志**：日志不记录请求体/响应体/API Key 与提示词正文。
- **自动更新**：仅 Windows 安装版在安装目录存在有效的 `resources/app-update.yml` 时启用；免安装版/绿色包/开发模式不发起更新检查。

## 上报时请勿附带

- 你的真实 API Key、GitHub 令牌或其他凭据；
- 个人数据或未脱敏的提示词/会话内容。

## 依赖安全

- 仓库启用了 Dependabot 安全更新与每周 npm 依赖检查（`.github/dependabot.yml`）。
- CI 运行 `npm audit --omit=dev`，当前生产与开发依赖审计均为 0 漏洞。
- 2FA/令牌建议：使用最小权限的细粒度 PAT；不要在 Issue、PR 或日志中粘贴任何令牌；如令牌疑似泄露请立即吊销并轮换。
