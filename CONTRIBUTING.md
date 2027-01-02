# 参与贡献（CONTRIBUTING）

欢迎提 Issue 与 Pull Request。提交前请先确认以下约定，能大幅减少往返沟通。

## 开发环境

- Windows 10 1809+ / Windows 11 x64，Node.js 20+（CI 使用 Node 24，实测 Node 24）。
- `npm ci` 安装依赖（CI 与本地保持一致；若 npm 默认跳过安装脚本导致 Electron 运行时缺失，可执行 `node node_modules/electron/install.js` 补齐，E2E 脚本也会自动补齐）。
- 常用命令：`npm run dev`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm test`、`npm run build`、`npm run e2e:ui`、`npm run e2e:library`。

## 提交 PR

1. 从 `main` 拉分支；`main` 受保护（需要 PR + `verify` 检查通过），不要直接推送到 `main`。
2. 提交信息尽量使用 Conventional Commits（`feat:` / `fix:` / `docs:` / `chore:` / `refactor:`）。
3. 改动行为时请补充或更新测试：
   - 服务端/共享逻辑：`tests/unit.*.test.ts` 或 `tests/api.*.test.ts`；
   - UI 流程：`scripts/e2e-ui.ts`、`scripts/e2e-library.ts`。
4. 提交前本地至少跑：`npm run typecheck && npm run lint && npm run format:check && npm test`。
5. 不要提交 `dist/`、`release/`、`data/`、`node_modules/`、`coverage/` 或任何真实 API Key / 令牌。

## 代码约定

- 所有界面文案使用中文原文并补齐 `src/web/lib/zh-en.json` 对应译文（模板句用 `{0}`/`{1}` 占位）；用户内容与抓取内容需带 `data-no-i18n` 或按标签跳过翻译。
- 服务端不记录请求体、API Key 或提示词正文；外部输入按不可信数据处理。
- 新增文案或功能时同步更新 `README.md`、`docs/` 与 `CHANGELOG.md`。

## 版本发布（维护者）

1. 更新 `CHANGELOG.md`；
2. `npm run version:bump -- x.y.z`（同步 package.json、锁文件、APP_VERSION、关于页与文档）；
3. 提交并合并 PR 后打 tag（`vX.Y.Z`）；
4. 推送 tag 会触发 `.github/workflows/release.yml` 自动测试、打包三套交付物、冒烟并创建/更新 GitHub Release（含 `latest.yml` 与 `.blockmap`）。
