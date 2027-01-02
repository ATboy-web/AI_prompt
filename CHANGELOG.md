# 更新日志（CHANGELOG）

本项目版本号遵循语义化版本（`主版本.次版本.修订号`）；桌面安装包/免安装版的版本号与 `package.json`、`src/shared/constants.ts`、GitHub Release tag 保持一致。

## v1.4.3

**依赖大版本升级与 CI 治理**

- 升级 Vite 8.4.6 与 @vitejs/plugin-react 6.4.0（同步升级 vite 配置适配 import.meta.dirname）；package.json 增加 `"type": "module"` 并将服务端遗留的 `require()` 改为静态导入，构建告警清零。
- 依赖更新：zustand 5.1.1、esbuild 0.28.2、tsx 4.23.18、typescript-eslint 8.79.0、eslint-plugin-react-hooks 7.1.1（electron 保持 45.8.2）。
- GitHub Actions 升级：actions/checkout v7.0.1、actions/setup-node v7.2.0、actions/upload-artifact v7.0.2（均固定 SHA）。
- Dependabot 配置：忽略 Tailwind 4 与 ESLint 10 的破坏性主版本升级，待单独迁移后再放开。

## v1.4.2

**体验、可靠性与发布工程**

- 首屏优化：会话页、提示词库、Skill 工坊改为 `React.lazy` 按需加载，首页主包不再包含这三个页面的代码。
- 自动更新配置校验抽为纯函数 `src/shared/updateConfig.ts`（`parseUpdateConfig` / `isValidUpdateConfig`），主进程仅当安装包内 `app-update.yml` 指向有效的 GitHub 或 generic 更新源时启用更新检查，并新增对应单元测试。
- `e2e:library` 支持 `--offline`（跳过真实网络抓取）；PR 的 CI 只跑离线部分，降低外部网络抖动导致的偶发失败。
- 新增 `.github/workflows/release.yml`：推送 `v*` tag 时自动校验版本、测试、构建三套交付物、安装版冒烟，并创建/更新 GitHub Release 上传安装包、免安装版、绿色包、`latest.yml` 与 `.blockmap`。
- 新增 `scripts/bump-version.mjs` 与 `npm run version:bump`，一条命令同步 `package.json`、锁文件、`APP_VERSION`、关于页兜底版本与文档中的版本号。
- 新增 `.github/dependabot.yml`（npm 每周分组更新、GitHub Actions 每月更新）；`.gitignore` 忽略 `coverage/`。
- 新增 `SECURITY.md`、`CONTRIBUTING.md` 与本 `CHANGELOG.md`。

## v1.4.1

**依赖安全、更新通道与工程加固**

- 依赖锁定精确版本；`overrides` 将传递依赖 `glob` 升至 15.0.21、`minimatch` 升至 11.0.33、`semver` 升至 7.8.6、`tar` 升至 8.2.4，`npm audit` 达到 0 漏洞，并在 CI 加入 `npm audit --omit=dev` 门禁。
- 自动更新通道由占位地址改为 GitHub Releases（`build.publish`：`provider: github`，`ATboy-web/AI_prompt`），打包自动生成 `resources/app-update.yml`；上传 `latest.yml` 与 `.blockmap`。
- Vite 拆分 `react` / `router` / `markdown` / `vendor` chunk；`@fastify/static` v10 的 `setHeaders` 改用 `reply.header`。
- CI 新增 `format:check`、`e2e` job（`e2e:ui` + `e2e:library`）与打包后静默安装冒烟；新增 `scripts/smoke-exe.mjs` 与 `scripts/ensure-electron.mjs`。

## v1.4.0

**中英文一致性、内置词库扩充与使用帮助**

- 重写运行时 DOM 翻译引擎：模板匹配（`{0}/{1}` 占位句）替代短词子串替换，支持 `placeholder/title/aria-label` 与 `select/option`，同步 `document.title` 与 `html lang`；语言状态统一为 `useLang` 单一来源；中英词典扩充至 2250 条；用户/抓取内容加 `data-no-i18n` 保持原文。
- 内置提示词库扩充到 619 条：新增 150 条精编模板（10 大分类各 15 条，带摘要与质量分）；首次空库自动装载，老版本升级只补入新增模板；词库页新增按分类浏览与数量。
- 新增 4 步首次启动新手引导与 9 节双语帮助中心（支持关键词搜索、可重看引导）。

## v1.3.0

**试用反馈修复**

- 中英文切换重写为运行时 DOM 翻译引擎（No Re-render）。
- 新增内置离线引擎 `builtin-offline`：不配置任何 API Key 也可完成分析、生成、修改、试跑与词库管理。
- 内置离线语料 54 → 459 条；单文件免安装版改为缓存式快速启动（实测热启动 ~0.6s）。

## v1.2.0

- 词库 SQLite FTS5 全文索引与批量维护（标签重命名、重复清理、按条件删除）。
- 抓取引擎支持 robots.txt、增量抓取与并发；版本对比语义化摘要；多模型并排试跑。
- 对外 API Key 过期/范围/轮换；脱敏备份与恢复、诊断包；深色模式与中英文切换；ESLint/Prettier/c8/CI。

## v1.1.0

- 提示词库与外部抓取、Skill 打包（SKILL.md + prompts/ + manifest.json + ZIP）。
- 参考资源导航（F14）与对外 API（F17）。

## v1.0.0

- 首个可交付版本：需求输入、追问澄清、固定 8 模块流式生成、版本时间线/对比/恢复、手动编辑、快捷操作与自然语言指令修改、试跑、模型与搜索设置、用量统计、安装程序与免安装版。
