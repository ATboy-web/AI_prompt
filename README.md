# 提示词工坊 PromptCraft（Windows 桌面应用）

[![CI](https://github.com/ATboy-web/AI_prompt/actions/workflows/ci.yml/badge.svg)](https://github.com/ATboy-web/AI_prompt/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-v1.4.3-blue.svg)](https://github.com/ATboy-web/AI_prompt/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D6.svg)](#1-快速开始最终用户)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933.svg)](#5-开发与构建命令)

> 本地优先的 AI 提示词工作台：把一句模糊的需求，经过「判断信息是否充分 → 必要时追问 → 按固定 8 模块结构生成 → 继续修改 → 版本对比/恢复 → 试跑验证」变成一份可直接复制使用的高质量提示词。
>
> 文档导航：[更新日志 CHANGELOG](CHANGELOG.md) · [安全策略 SECURITY](SECURITY.md) · [贡献指南 CONTRIBUTING](CONTRIBUTING.md) · [用户安装与使用说明](docs/用户安装与使用说明.md)

本仓库是依据 `AI提示词软件-开发文档-v1.0.md`（v1.2 基线）完成的可交付桌面软件：Electron 桌面外壳 + 内置本地 Fastify 服务 + React 前端 + 本机 SQLite 存储，可用 `npm run dist` 一键生成 Windows NSIS 安装程序。

## 1. 快速开始（最终用户）

- 安装包：`release/PromptCraft-Setup-1.4.3.exe`（Windows 10 1809+ / Windows 11，x64，约 118 MB）
- 免安装版（任选其一）：
  - 单文件免安装（快速启动缓存版）：`release/PromptCraft-Portable-1.4.3.exe`（约 152 MB，双击即可运行，无需安装或管理员权限）
  - 解压即用 ZIP 绿色包：`release/PromptCraft-Portable-1.4.3-win-x64.zip`（约 156 MB，解压到任意可写目录，双击 `PromptCraft.exe`）
- 双击安装（可选择安装目录，默认创建桌面快捷方式「提示词工坊」与开始菜单项），安装后自动启动。
- 首次使用：**无需配置任何 API Key**，应用默认使用「内置离线引擎」，分析/追问/生成/修改/试跑/回归与提示词库（首次启动自动装载 619 条离线内容：10 条内置示例 + 150 条精编模板 + 459 条开源语料）全部可用、不联网不产生费用。需要更高质量的生成效果时：右上角「模型设置（可选）」→ 供应商预设 → 填写 Base URL / 模型名 / API Key → 测试连接 → 保存。支持 DeepSeek、通义千问（兼容模式）、Kimi、OpenAI、Anthropic、Ollama（本地免 Key）以及任意 OpenAI 兼容网关。
- 联网搜索（可选）：设置 →「联网搜索」→ 选择 Tavily / Brave / SerpAPI / SearXNG（自建）/ 自定义搜索代理 → 测试搜索 → 保存并「设为启用」；之后在首页或结果页打开会话级「联网搜索」开关即可。
- 免安装版不需要安装，也不会写入注册表或创建快捷方式：单文件 exe 采用缓存式快速启动，首次运行释放程序到 `%LOCALAPPDATA%\PromptCraft-Portable-Cache\<版本-哈希>`，之后双击立即启动（冷启动约 4 秒、热启动约 0.6 秒），数据始终保存在 exe 所在目录；ZIP 绿色包解压到任意可写文件夹后直接运行，数据保存在解压目录的 `PromptCraft-Data` / `PromptCraft-UserData`；若程序目录不可写则自动回退到 `%APPDATA%\PromptCraft-Portable`。免安装版不支持自动更新，请手动下载新版本。
- 详细图文步骤与常见问题见 [`docs/用户安装与使用说明.md`](docs/用户安装与使用说明.md)。

## 2. 需求梳理与实现对照

见 [`docs/需求梳理与实现对照.md`](docs/需求梳理与实现对照.md)。核心范围：

| 编号 | 功能 | 实现状态 |
|---|---|---|
| F01 | 原始需求输入（4000 字、示例、Ctrl/Cmd+Enter、草稿） | 已实现 |
| F02 / F03 | 规则预检 R1–R7、槽位分析、评分决策、1–4 题/轮×最多 2 轮追问、跳过/默认/其他 | 已实现 |
| F04 | 需求简报 Brief 合并（优先级、来源、假设清单、未确认项） | 已实现 |
| F05 | 固定 8 模块结构生成（SSE 流式、停止、结构校验/自动修复、占位底稿） | 已实现 |
| F06 | 结构化视图 / 原文视图、复制、导出 `.md`、来源面板、需求简报查看 | 已实现 |
| F07 | 手动编辑（整篇 / 单模块、草稿恢复、无变化提示、Ctrl+S / Esc） | 已实现 |
| F08 | 快捷 AI 修改（补充/加强/精简/改写/纠错/翻译，局部模块作用域、越界忽略） | 已实现 |
| F09 | 自然语言指令修改（可执行/澄清反问/连续澄清上限/失败不产生版本） | 已实现 |
| F10 | 版本时间线、只读查看历史、任意两版本行级 diff、恢复（产生新版本） | 已实现 |
| F11 | 历史会话（分页、关键字过滤、重命名、删除级联、恢复现场、显示 API 会话） | 已实现 |
| F12 | 模型设置（最多 5 套、DPAPI/本机密钥加密、掩码、测试连接、拉取模型、单价） | 已实现 |
| F13 | 停止生成并保存不完整版本，可「补充」补全 | 已实现 |
| F14 | 参考资源导航（仅外链、分类、隐藏状态、核对日期） | 已实现（V1.1 项，已提供） |
| F15 | 网络搜索（5 种适配器、查询规划、过滤去重、防注入、缓存、配额、降级、引用校验） | 已实现 |
| F16 | 多供应商 AI API 适配、调用日志与用量/费用估算、提示词试跑（占位符/流式/历史/对比/评分/工具调用） | 已实现 |
| F17 | 对外 API（`/v1/*` + OpenAPI 3.1 + Key 哈希 + 限流 + 审计 + 仅本机） | 已实现（V1.1 项，已提供） |
| 扩展 A | 提示词库（保存生成结果/手动/导入/抓取；搜索、分类、标签、收藏、去重、导出备份） | 已实现（本次新增） |
| 扩展 B | Skill 工坊（从外部提示词导航站点/仓库批量抓取提示词 → 本地库 → 打包为 SKILL.md + prompts/ + manifest.json + ZIP） | 已实现（本次新增） |

## 3. 技术方案

| 层次 | 选型 | 说明 |
|---|---|---|
| 桌面外壳 | Electron 45 | 单实例、托盘、菜单、安全上下文隔离、外链交给系统浏览器 |
| 本地服务 | Node.js 24（Electron 内置）+ Fastify 5 | 仅监听 `127.0.0.1`，端口 3001 起（占用自动顺延），SSE 流式 |
| 数据存储 | Node 内置 `node:sqlite`（SQLite 3） | 单文件 `app.db`（WAL），无需原生模块重编译，打包零风险 |
| 前端 | React 19 + TypeScript + Vite 6 + Tailwind CSS 3 + Zustand | 单页应用，由本地服务托管静态资源 |
| 密钥保护 | Electron `safeStorage`（Windows DPAPI）+ AES-256-GCM 回退 | 仅存密文；接口只返回掩码；日志自动脱敏 |
| 打包 | electron-builder 26（NSIS） | 一键 `npm run dist` 生成安装程序（约 118 MB）；不签名（如需签名可配置证书） |

说明：开发文档建议 pnpm workspace 单仓库；本交付为单包结构（`src/shared`、`src/server`、`src/web`、`electron`、`tests`、`scripts`），功能与接口契约保持一致，安装包更简洁。

## 4. 目录结构

```
.
├─ electron/                    # Electron 主进程（TypeScript）与 preload
├─ src/
│  ├─ shared/                   # 前后端共享：8 模块结构解析/校验/合并/diff、常量、错误码、降级问题、类型、token 估算
│  ├─ server/
│  │  ├─ index.ts / app.ts / routes.ts / sse.ts / context.ts / logger.ts
│  │  ├─ storage/               # SQLite 表结构、迁移、启动恢复、密钥加密
│  │  ├─ llm/                   # 模板加载与校验、OpenAI 兼容/Anthropic/Mock 适配器、PromptAssembler
│  │  ├─ rules/engine.ts        # R1–R7 预检、评分、决策、追问裁剪、Brief 合并
│  │  ├─ search/                # 5 种搜索适配器、安全过滤/去重/脱敏、SearchService（规划/缓存/配额）
│  │  ├─ crawl/                 # 安全抓取器(fetcher)、HTML/JSON/CSV/MD 抽取器、sitemap 解析、内置离线语料
│  │  ├─ skills/zip.ts          # 零依赖 ZIP 写入器（DEFLATE + UTF-8 文件名）
│  │  ├─ services/              # 会话、分析、生成、修改、版本、设置、试跑、对外 API、提示词库、抓取、Skill 打包
│  │  ├─ usage/usage.ts         # 调用日志、token/费用估算、用量汇总
│  │  ├─ config/presets.ts      # 模型与搜索供应商预设
│  │  └─ templates/             # 5 套 Meta-Prompt 模板 + manifest（含 SHA-256 校验）
│  └─ web/                      # 前端页面与组件
├─ scripts/build.mjs            # 一键构建（Vite + esbuild 打包服务/主进程 + 复制模板资源）
├─ scripts/dev.mjs              # 开发模式（Vite HMR + 本地服务 + Electron）
├─ tests/                       # 单元测试 + 集成测试（node:test + tsx）
├─ docs/                        # 需求梳理、用户安装使用说明
├─ build/                       # 应用图标（ico/png）
├─ release/                     # 安装包产物
└─ AI提示词软件-开发文档-v1.0.md  # 原始开发文档
```

## 5. 开发与构建命令

> 说明：`release/` 下的安装包与免安装包体积较大（单个 120–160 MB，超过 GitHub 单文件 100 MB 限制），已由 `.gitignore` 排除、不随仓库提交；请按下方命令在本地一键构建，或从发布页下载。

环境要求：Windows x64、Node.js 20+（实测 Node 24）。

```bash
npm install            # 安装依赖
npm run dev            # 开发模式：Vite(5173) + 本地服务(3001) + Electron 窗口
npm run typecheck      # TypeScript 类型检查（前后端 + electron + 测试）
npm test               # 单元 + 集成测试（104 项，全部离线，内置离线引擎与 Mock 搜索）
npm run build          # 构建：dist/web（前端）、dist/server、dist/electron、dist/templates
npm start              # 以生产构建启动 Electron
npm run dist           # 构建 + 一键生成 Windows NSIS 安装程序（release/PromptCraft-Setup-1.4.3.exe）
npm run dist:portable-fast  # 构建 + 生成快速启动单文件免安装程序（release/PromptCraft-Portable-1.4.3.exe）
npm run dist:portable-zip  # 构建 + 生成解压即用 ZIP 绿色包（release/PromptCraft-Portable-1.4.3-win-x64.zip）
npm run dist:all       # 一次生成安装版 + 单文件免安装版 + ZIP 绿色包
npm run dist:dir       # 仅生成解包目录（release/win-unpacked）
npm run e2e:ui         # Electron 界面端到端检查（52 项，含引导/帮助中心/语言切换）
npm run e2e:library    # 提示词库与 Skill 工坊端到端检查（含真实来源抓取）
npm run e2e:ci         # 连续运行两套 E2E（CI 使用）
npm run smoke:exe -- release/PromptCraft-Setup-1.4.3.exe --expect-version 1.4.1  # 启动打包产物做健康检查
npm audit --omit=dev   # 生产依赖安全审计（当前 0 漏洞）
```

### 离线演示模式（Mock 模型 / Mock 搜索）

不配置任何真实 Key 也可以完整验收全部流程：

```powershell
# Windows PowerShell
$env:MOCK_LLM="1"; $env:MOCK_SEARCH="1"; Start-Process -FilePath "C:\Program Files\PromptCraft\PromptCraft.exe" -ArgumentList ""
```

也可以开发模式：`set MOCK_LLM=1 && set MOCK_SEARCH=1 && npm run dev`。Mock 模式仅用于演示/测试，正常安装后默认为关闭（`MOCK_LLM=0`、`MOCK_SEARCH=0`）。

## 6. 环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `HOST` | `127.0.0.1` | 本地服务监听地址（保持回环，不要改为对外暴露） |
| `PORT` | `3001` | 本地服务端口（被占用时自动顺延） |
| `DATA_DIR` | `%APPDATA%\PromptCraft\data` | 数据目录（`app.db`、`logs/`、`.secret`） |
| `LOG_LEVEL` | `info` | 日志级别（`debug/info/warn/error`），日志自动脱敏 |
| `MOCK_LLM` | `0` | `1` = 使用内置 Mock 模型（不访问真实 AI API） |
| `MOCK_SEARCH` | `0` | `1` = 使用内置 Mock 搜索（不访问真实搜索服务） |
| `SEARCH_ENABLED_BY_DEFAULT` | `false` | 新会话是否默认开启联网搜索 |
| `ANALYZE_TIMEOUT_MS` / `GENERATE_FIRST_TOKEN_TIMEOUT_MS` / `GENERATE_TOTAL_TIMEOUT_MS` / `REVISE_TIMEOUT_MS` / `RUN_FIRST_TOKEN_TIMEOUT_MS` / `RUN_TOTAL_TIMEOUT_MS` | 60000 / 15000 / 180000 / 90000 / 15000 / 300000 | 模型调用超时 |
| `SEARCH_QUERY_TIMEOUT_MS` / `SEARCH_RUN_TIMEOUT_MS` | 8000 / 20000 | 搜索单查询与整体超时 |
| `EXTERNAL_API_DEFAULT_ENABLED` | `false` | 对外 API 是否默认开启（仍建议在设置页手动开启） |

## 7. 数据位置与备份

- 数据目录：`%APPDATA%\PromptCraft\data\`（安装版）；开发模式为项目根 `data/`。
- `app.db`（SQLite，WAL 模式会同时存在 `app.db-wal`、`app.db-shm`）；`logs/app.log`（10MB 轮转，保留 3 份）；`.secret`（非 Windows 或 DPAPI 不可用时的 AES 回退密钥）。
- 备份：退出应用后复制整个 `data` 目录；恢复时整体覆盖。
- 卸载程序默认保留 `%APPDATA%\PromptCraft` 数据；如需彻底清除，卸载后手动删除该目录。

## 8. 安全说明

- 本地服务仅监听 `127.0.0.1`，并校验 `Host` / `Origin`（防跨站与 DNS rebinding）；对外 API 还需独立 API Key（只存 `sha256(key + salt)`）。
- 所有 API Key 加密存储（DPAPI / AES-256-GCM）；接口永不返回明文；日志与 `api_calls` 不记录 Key 与提示词正文。
- 只有用户发起分析/生成/修改/搜索/试跑时，才会把必要内容发送给用户自己配置的服务；联网搜索结果作为不可信数据处理：过滤提示词注入、剔除内网/非法链接、PII 脱敏、去重、长度限制，并在保存前校验引用编号与 URL。
- 未做代码签名：Windows SmartScreen 首次运行可能提示「未知发布者」，属正常现象；如需消除，请在 `package.json` 的 `build.win` 中配置代码签名证书后再执行 `npm run dist`。

## 9. 提示词库与 Skill 工坊（v1.1 新增）

### 9.1 提示词库（保存与管理）

- 入口：首页右上角「提示词库」，或结果页工具栏「保存到提示词库」。
- 保存来源：生成结果（服务端按会话版本读取可信正文保存）、手动新增、JSON/Markdown/TXT 导入、外部抓取（标记 `source=crawled`）。
- 能力：按标题/摘要/正文/标签搜索，按分类（写作/编程/分析/设计/翻译/学习/商业/角色扮演/效率/通用）、来源、标签、收藏筛选，按最近更新/质量分/使用次数/标题排序；详情查看与编辑、收藏、复制（使用计数）、单条导出 `.md`+`.json`、整库导出 JSON 备份、删除、清空全部抓取内容。
- 去重：以「归一化标题 + 正文」指纹与正文内容哈希双重去重，重复保存返回已有条目而不新增。

### 9.2 Skill 工坊（抓取 → 打包）

- 入口：首页右上角「Skill 工坊」或提示词库页右上角入口；三步式界面：① 抓取外部提示词 ② 挑选并打包成 Skill ③ 我的 Skill 包。
- 内置抓取来源（可关闭/编辑，内置项不可删除）：
  1. 内置离线提示词语料（619 条：150 条精编模板 + 459 条开源语料，零网络，首次空库自动装载，也可手动装载）；
  2. AiShort 社区提示词（`https://www.aishort.top/sitemap.xml`，逐页解析 `/prompt/{id}` 详情页）；
  3. ChatGPT-Shortcut 中文提示词库（GitHub raw JSON，280 条，含标题/正文/描述/标签）；
  4. Best Chinese Prompt 中文表格（GitHub raw Markdown 表格，解析畸形表头与图片列）；
  5. Awesome ChatGPT Prompts（GitHub raw CSV，3,259 条英文，可设置单次上限）。
- 自定义来源：支持 `github_raw`（JSON/CSV/MD 原始数据）、`sitemap`（站点地图 + 路径正则 + 页数上限）、`page`（单页/列表页 + 可选详情链接正则）；仅允许 `https://`，拒绝内网/回环/带凭据地址，逐跳校验重定向。
- 抓取实现：SSE 实时进度（来源/页面/新增/重复/跳过/失败），单请求超时与 20MB 大小上限，站点详情页并发 ≤3 且按来源设置限速，失败自动降级并记录原因；解析器含提示词注入与导航噪声过滤、质量评分、分类映射、正文去重、同名标题自动编号。
- Skill 打包：按分类/来源/关键词/收藏/数量/排序自动选题（或指定条目），生成 `SKILL.md`（YAML frontmatter + 使用说明 + 分类概览 + 提示词索引表）、`manifest.json`（机器可读清单）、`README.md`、`references/sources.md`（来源清单）、`prompts/<分类>/NNN-标题.md`；落盘到 `%APPDATA%\PromptCraft\data\skills\<slug>\` 并生成 `<slug>.zip`，界面可在线预览任意文件、下载 ZIP、按最新库重建、删除。
- 新增数据表（数据库 `user_version = 2`，旧库自动迁移）：`library_items`、`crawl_sources`、`crawl_runs`、`skill_packages`。

### 9.3 新增 API 摘要

| 方法 路径 | 用途 |
|---|---|
| `GET /api/library`、`GET /api/library/meta`、`GET /api/library/search` | 库列表/统计/分类、元数据、快速搜索 |
| `POST /api/library`、`PUT /api/library/:id`、`DELETE /api/library/:id`、`POST /api/library/:id/use` | 新增（含从会话版本保存）、编辑、删除、使用计数 |
| `GET /api/library/export`（`?download=1` 直接下载）、`POST /api/library/import`、`POST /api/library/seed-builtin`、`DELETE /api/library/crawled` | 导出、导入、装载内置示例、清空抓取 |
| `GET/POST /api/crawl/sources`、`PUT/DELETE /api/crawl/sources/:id`、`POST /api/crawl/sources/reset` | 抓取来源管理 |
| `POST /api/crawl/run`（SSE，`{sync:true}` 时同步返回）、`POST /api/crawl/cancel/:runId`、`GET /api/crawl/runs` | 抓取执行/取消/记录 |
| `GET/POST /api/skills`、`GET/DELETE /api/skills/:id`、`GET /api/skills/:id/file?path=`、`GET /api/skills/:id/download`、`POST /api/skills/:id/rebuild`、`POST /api/skills/preview` | Skill 预览、创建、文件查看、ZIP 下载、重建、删除 |

## 9.4 v1.2 增强一览

| 主题 | 内容 |
|---|---|
| 词库检索与维护 | SQLite FTS5 trigram 全文索引（`library_fts`，触发器自动同步，异常时启动自愈）+ 短词 LIKE 回退；批量收藏/删除、标签重命名、重复内容检测清理、按来源/分类条件删除 |
| 抓取引擎 | 遵守 `robots.txt`（可切换忽略）、增量抓取（`crawl_url_cache` 跳过已抓成功的 URL，支持强制全量）、并发页数 1–5 可配置 |
| 版本与对比 | 版本保留上限 200 的安全淘汰（当前版本/被引用版本永不淘汰）；版本对比新增语义化变更摘要（约束/示例/步骤/格式/精简/扩写/语气迁移 + 占位符增删 + 字数变化） |
| 试跑 | 同版本多模型并排试跑（2–5 个模型，每个模型可重复 1–3 次），每个模型独立保存试跑记录 |
| 对外 API | Key 支持有效期（`expires_at`）与端点范围（`scopes_json`），过期 401 `API_KEY_EXPIRED`、越权 403 `API_KEY_SCOPE_FORBIDDEN`、一键轮换 |
| 备份与诊断 | 「设置 → 数据与维护」：脱敏备份导出、备份恢复（只新增不覆盖）、SQLite `VACUUM INTO` 快照（保留 10 份）、诊断 JSON、最近日志（自动脱敏） |
| 体验 | 浅色/深色/跟随系统主题、核心界面中英文切换、Modal `aria-labelledby` + 焦点陷阱/Esc |
| 工程 | ESLint 9 扁平配置、Prettier、c8 覆盖率（`.c8rc.json`）、GitHub Actions CI（`.github/workflows/ci.yml`）、路由拆分为 `routes.ts` + `routes.library.ts`、依赖分区整理（运行时依赖移入 `dependencies`） |
| 交付 | electron-updater 自动更新（安装版指向 GitHub Releases：`build.publish` = `provider: github`，`ATboy-web/AI_prompt`；打包时生成 `resources/app-update.yml`，仅当该文件有效时才检查更新）、菜单与「资源与关于」检查更新、v1.2.0 安装包 |
| 免安装版 | 单文件便携 exe（electron-builder `portable`，`unpackDirName:false` 每次独立临时目录并在退出时清理）+ ZIP 绿色包（`scripts/make-portable-zip.mjs`，含 `portable.mode` 标记与使用说明）；运行时数据目录跟随程序目录（`PromptCraft-Data`/`PromptCraft-UserData`），不可写时回退 `%APPDATA%\PromptCraft-Portable`；免安装版自动禁用更新检查 |

新增 API：`GET /api/library/tags`、`POST /api/library/tags/rename`、`POST /api/library/batch/favorite|delete|delete-by-filter`、`GET /api/library/duplicates`、`POST /api/library/duplicates/purge`、`POST /api/sessions/:id/versions/:versionId/regression`、`POST /api/crawl/sources/clear-cache`、`GET /api/backup/export`、`POST /api/backup/restore`、`GET /api/diagnostics`、`POST /api/diagnostics/snapshot`、`GET /api/diagnostics/snapshots`、`GET /api/diagnostics/logs`、`POST /api/external-api/keys/:keyId/rotate`。

## 9.5 v1.3 改进（试用反馈修复）

| 反馈问题 | 处理方式 |
|---|---|
| ① 中英文切换错误、不完整还卡顿 | 重写为**运行时 DOM 翻译引擎**（`src/web/lib/domTranslate.ts` + 1400+ 词条的 `src/web/lib/zh-en.json`）：切换语言时只遍历一次文本节点/少量属性（不改组件状态、不触发 React 整树重渲染），新增内容用 MutationObserver 增量翻译；切回中文逐节点恢复原文；用户内容（需求、提示词正文、回答、Markdown、textarea/input/pre/code）带 `data-no-i18n` 或按标签跳过不误翻。实测切换瞬间完成，页面全量英文覆盖（按钮/设置/词库/Skill/试跑/弹窗）。 |
| ② 本地内置提示词库内容太少 | 内置离线语料从 54 条扩充到 **459 条**（中文 297 条来自开源 ChatGPT-Shortcut，英文 162 条来自开源 Awesome ChatGPT Prompts，覆盖 10 个分类）；首次启动（空库）通过 `autoSeedLibrary:true` **自动装载** 10 条内置示例 + 459 条语料；提示词库页面装载按钮仍可用。 |
| ③ 必须配置 API 是错误选择，离线用户无法使用 | 新增**内置离线引擎** `builtin-offline`：没有任何模型配置时 `resolveModelConfig` 自动回退离线引擎，**分析、追问、生成、快捷操作、指令修改、试跑、多模型回归、对外 API** 全部可用（不联网、无费用）；首页/设置页不再强制跳转配置，只提示“当前使用内置离线引擎，配置大模型可获更高质量”；试跑面板直接提供“用内置离线引擎试跑”。配置了模型后仍按原逻辑使用真实模型。 |
| ④ 免安装版本双击后打开很慢 | 单文件免安装版改为**缓存式快速启动器**（NSIS，`scripts/portable-fast.nsi` + `scripts/make-portable-fast.mjs`）：首次运行解压到 `%LOCALAPPDATA%\PromptCraft-Portable-Cache\<版本-哈希>`（非 solid 压缩），之后双击只检查 `.ready` 标记直接启动缓存中的 `PromptCraft.exe`，不再重复解压；数据仍保存在 exe 同目录；升级自动清理旧版本缓存。实测冷启动 ~4s、热启动 ~0.6s（旧版每次 ~11s）。 |

兼容说明：原有 `MOCK_LLM=1` 测试模式行为保持不变（未配置模型时仍返回 `mock` 引擎）；普通模式未配置模型由 `mock` 语义扩展为 `builtin-offline`，现有 102 项测试（新增离线模式集成 2 项、离线引擎/词典单元 3 项）全部通过。

## 9.6 v1.4 改进（中英文一致性 · 内置词库扩充 · 使用帮助引导）

| 主题 | 内容 |
|---|---|
| 中英文切换一致性 | 重写运行时 DOM 翻译引擎（`src/web/lib/domTranslate.ts`）：模板匹配（`{0}/{1}` 占位句）替代子串替换、支持 `placeholder/title/aria-label` 与 `select/option`、`document.title` 与 `html lang` 同步；语言状态统一为 `useLang` 单一来源（`i18n.ts`），`prefs.ts` 只保留主题；中英词典清洗并扩充到 **2250 条**；界面混合 JSX 句子改写为整句模板串；用户/抓取内容（会话标题、提示词正文、标签、来源名、Skill 名等）加 `data-no-i18n` 保持原文。 |
| 内置提示词库扩充 | 新增 150 条应用内精编模板（`src/server/crawl/builtinTemplatesA/B.ts`，10 大分类各 15 条，带一句话摘要与 82–90 质量分，来源标记「内置精编模板」）；与 10 条内置示例 + 459 条开源语料合计 **619 条**；首次空库自动装载全部，老版本升级时只补入新增精编模板（`BUILTIN_SEED_VERSION = 2`，按内容指纹去重不动用户数据）；词库页新增「按分类浏览」数量条与一键装载内置模板与语料。 |
| 使用帮助与引导 | 首次启动自动弹出 4 步新手引导（可跳过、上一步/下一步、关闭后写入 `pc.ui.help.seen` 不再弹出）；顶部栏（首页/会话/词库/Skill 工坊）与「资源与关于」提供「使用帮助」帮助中心（快速上手、固定 8 模块、修改与版本、提示词库、Skill 工坊、模型与搜索、数据与隐私、快捷键、常见问题，共 9 节），支持关键词搜索与双语内容，并可随时重看引导。 |

## 9.7 v1.4.1 全面优化

| 主题 | 内容 |
|---|---|
| 依赖安全与锁定 | 依赖全部锁定精确版本；`overrides` 将传递依赖 `glob` 13.0.7 → 15.0.21、`minimatch` 10.2.6 → 11.0.33、`semver` → 7.8.6、`tar` 7.5.24 → 8.2.4；`npm audit` 与 `npm audit --omit=dev` 均为 **0 漏洞**；CI 增加 `npm audit --omit=dev` 门禁。 |
| 自动更新通道 | `build.publish` 从占位域名改为 GitHub Releases（`provider: github`，`ATboy-web/AI_prompt`）；打包流程自动写入 `resources/app-update.yml`；`isUpdaterSupported` 改为校验该文件存在且 provider 有效，占位/缺失时不发起任何请求。 |
| 前端构建 | Vite 拆分 `react` / `router` / `markdown` / `vendor` chunk，主包由 ~558 KB 降至 ~475 KB（gzip 后更小），利于缓存与首屏。 |
| CI 与发布质量门禁 | `ci.yml` 新增 `format:check`、`npm audit`、独立 `e2e` job（`e2e:ui` + `e2e:library`，失败截图作为 artifact）；`package` job 增加「静默安装 → 启动 /api/health → 卸载」冒烟检查；新增 `scripts/smoke-exe.mjs`（`npm run smoke:exe`）。 |
| 静态资源 | `@fastify/static` v10 的 `setHeaders` 改用 `reply.header` 设置 `Cache-Control`（index.html `no-cache`，assets `immutable`），移除无效的旧版兜底。 |

## 9.8 v1.4.2 优化（首屏、可测性与发布自动化）

| 主题 | 内容 |
|---|---|
| 首屏体积 | 会话页、提示词库、Skill 工坊改为 `React.lazy` 路由懒加载，主入口 chunk 由 ~475 KB 降至 ~348 KB（首页仅保留必要代码，首次进入后续页面按需加载）。 |
| 自动更新可测性 | 将 `app-update.yml` 解析与合法性校验抽为纯函数 `src/shared/updateConfig.ts`（`parseUpdateConfig` / `isValidUpdateConfig`），主进程复用之；新增 `tests/unit.update-config.test.ts` 覆盖 github/generic、占位域名与缺字段场景。 |
| CI 稳定性 | `e2e:library` 支持 `--offline` 跳过真实站点抓取；PR CI 只跑离线词库 E2E，主分支/手动运行完整版本，降低外部网络导致的偶发失败。 |
| 发布自动化 | 新增 `.github/workflows/release.yml`：推送 `v*` tag 自动校验版本一致性、测试、构建安装包/免安装版/绿色包、安装版冒烟，并创建/更新 GitHub Release 上传资产（含 `latest.yml` 与 `.blockmap`，支撑自动更新）。 |
| 版本与治理 | 新增 `scripts/bump-version.mjs`（`npm run version:bump -- x.y.z`）统一更新所有版本引用；新增 `.github/dependabot.yml`、`CHANGELOG.md`、`SECURITY.md`、`CONTRIBUTING.md`；`.gitignore` 忽略 `coverage/`。 |

## 9.9 v1.4.3 依赖与构建升级

| 主题 | 内容 |
|---|---|
| 构建工具 | Vite 8.4.6 + @vitejs/plugin-react 6.4.0；`package.json` 增加 `type: module`、`vite.config.ts` 改用 `import.meta.dirname`，消除构建告警；服务端 `generationService` 中最后一处 `require()` 改为静态导入 |
| 依赖更新 | zustand 5.1.1、esbuild 0.28.2、tsx 4.23.18、typescript-eslint 8.79.0、eslint-plugin-react-hooks 7.1.1（electron 保持 45.8.2） |
| CI Actions | checkout v7.0.1 / setup-node v7.2.0 / upload-artifact v7.0.2（固定 SHA） |
| Dependabot | 忽略 tailwindcss 与 eslint 的主版本升级（分别受 v4 配置迁移与 eslint-plugin-react peer 限制），其余自动更新合并处理 |

## 10. 测试与验证

- `npm test`：104 项离线测试 = 原有 70 项 + v1.1 新增 22 项（词库/Skill/抓取）+ v1.2 新增 4 项单元（robots.txt、FTS 查询构造、语义变更摘要）+ 6 项集成 + 1 项免安装模式接口测试 + v1.3 新增 3 项单元（离线引擎解析、语料完整性、中英词典）+ 2 项集成（无模型全流程离线可用、离线模式对外 API）+ v1.4 新增 1 项单元（帮助中心与新手引导双语内容完整性）+ v1.4.2 新增 1 项单元（自动更新配置解析与验权）；语料规模断言更新为 600+ 条且 10 分类精编模板各 ≥15 条、词典 ≥1000 条。
- `npm run e2e:ui`（52 项）：覆盖首次启动引导弹出/跳过、帮助中心打开与搜索、引导重看翻页与中英文切换。
- `npm run e2e:library`（21 + 9 项）：覆盖内置模板与语料装载、词库分类概览、Skill 打包与真实来源抓取；`--offline` 时跳过真实来源抓取（PR CI 使用，避免外部网络抖动）。
- `npm run smoke:exe`：对已安装/免安装可执行文件做健康检查（启动 → /api/health 版本校验 → 首页 HTML → 内置词库自动装载 → 进程存活）。
- 提示词库与 Skill 工坊：新增 12 项单元测试 + 5 项集成测试（含本地 HTTP 夹具模拟 HTML/JSON/sitemap/Markdown 抓取与 ZIP 校验），以及 21 项 Electron UI 检查（装载内置示例、搜索/筛选、详情编辑、导入、抓取、打包、预览 SKILL.md、下载 ZIP、从会话结果保存到库）全部通过；并实测真实站点抓取：AiShort(detail) 6 条、ChatGPT-Shortcut JSON 40 条、Best Chinese Prompt 表格 40 条、Awesome ChatGPT Prompts CSV 60 条，共 146 条打包为 150 文件 105 KB 的 Skill ZIP。
- 已完成的真实 Electron 端到端 UI 走查（Mock 模式，45 个检查点 + 21 项词库/Skill 检查）：首页 → 追问 → 生成 → 8 模块结果 → 快捷操作 → 指令修改 → 手动编辑 → 版本对比 → 试跑 → 设置五个分区 → 历史会话，全部通过且无页面 JS 错误。
- 已完成的安装包验证：静默安装到自定义目录 → 启动 → `/api/health`、首页 HTML、设置接口正常 → 退出 → 静默卸载 → 安装目录清空、快捷方式与卸载注册项移除、`%APPDATA%` 数据保留。
