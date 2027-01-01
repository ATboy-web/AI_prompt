/** 使用帮助内容（中英双语）：帮助中心与新手引导共用一份数据 */
import type { UiLang } from "./i18n";

export interface HelpSection {
  id: string;
  icon: "sparkle" | "book" | "wand" | "settings" | "shield" | "info" | "list" | "search";
  title: { zh: string; en: string };
  /** 段落型说明（每段一句/一组，可含列表） */
  intro?: { zh: string; en: string };
  groups?: Array<{
    heading?: { zh: string; en: string };
    items: Array<{ zh: string; en: string }>;
  }>;
}

export interface TourStep {
  icon: HelpSection["icon"];
  title: { zh: string; en: string };
  body: { zh: string; en: string };
  /** 可选的补充要点（3 条以内） */
  tips?: Array<{ zh: string; en: string }>;
}

const L = (zh: string, en: string) => ({ zh, en });
export const pickL = (v: { zh: string; en: string }, lang: UiLang) => (lang === "en" ? v.en : v.zh);

/** 帮助中心分节（顺序即导航顺序） */
export const HELP_SECTIONS: HelpSection[] = [
  {
    id: "start",
    icon: "sparkle",
    title: L("快速上手", "Getting started"),
    intro: L(
      "三步就能得到一份可直接复制的提示词：输入原始需求 → 回答少量追问 → 得到固定 8 模块结构的提示词，然后可以继续修改、对比版本与试跑验证。",
      "Three steps get you a copy-ready prompt: describe your task → answer a few clarifying questions → receive a prompt in a fixed 8-module structure, then keep revising, compare versions and test-run it.",
    ),
    groups: [
      {
        heading: L("① 输入原始需求（最多 4000 字）", "① Describe your task (up to 4,000 chars)"),
        items: [
          L(
            "用一句话或一段话说明「想让 AI 做什么、给谁看、有什么要求」，不必自己拆结构；右上角的示例按钮可以一键填入。",
            "State in a sentence or two what the AI should do, for whom and under what constraints; you don't need to structure it yourself. Example chips on the right fill it in with one click.",
          ),
          L(
            "页面底部的「联网搜索」开关可选：开启后会把搜索到的外部资料作为参考注入提示词，失败或为空不会阻断生成。",
            "The optional Web search switch near the bottom injects external references into the prompt; a failed or empty search never blocks generation.",
          ),
          L("快捷键 Ctrl/Cmd + Enter 直接提交，无需点击按钮。", "Press Ctrl/Cmd + Enter to submit without clicking the button."),
        ],
      },
      {
        heading: L("② 回答追问（最多 2 轮）", "② Answer clarifying questions (up to 2 rounds)"),
        items: [
          L(
            "系统会根据「任务目标、输出格式、目标读者、约束与边界」等关键信息打分；信息不足时先问 1–2 轮带选项的小问题。",
            "The system scores key information such as goal, output format, audience and constraints; when something is missing it asks 1–2 rounds of short multiple-choice questions first.",
          ),
          L(
            "可以直接点选项，也可以选「其他」补充说明；不回答的题会被记为默认假设并在提示词里注明。",
            'Pick an option or choose "Other" to add details; unanswered questions become explicit assumptions written into the prompt.',
          ),
          L(
            "信息充分（评分达到阈值）时会跳过追问，直接生成。",
            "When the brief is detailed enough, clarifications are skipped and generation starts immediately.",
          ),
        ],
      },
      {
        heading: L("③ 查看与使用结果", "③ Review and use the result"),
        items: [
          L(
            "结果页有「结构化视图」与「原文视图」两种展示：结构化视图逐模块展示 8 个模块，原文视图展示完整 Markdown。",
            "The result page offers a Structured view (the 8 modules one by one) and a Raw view (the full Markdown).",
          ),
          L(
            "「一键复制」可复制整份提示词；也可以复制单个模块、保存到提示词库，或导出为 .md/.json。",
            "Use One-click copy for the whole prompt, or copy a single module, save it to the Prompt Library, or export to .md/.json.",
          ),
          L(
            "点击模块上的「试跑」可以直接测试效果；「版本时间线」可回退、对比任意两个版本。",
            "Use Test run on a prompt to check its effect right away; the version timeline lets you restore or compare any two versions.",
          ),
        ],
      },
    ],
  },
  {
    id: "modules",
    icon: "list",
    title: L("固定 8 模块结构", "Fixed 8-module structure"),
    intro: L(
      "每份生成的提示词都包含 8 个固定模块，顺序与标题保持稳定，方便直接复用与版本对比：",
      "Every generated prompt contains the same 8 modules with stable order and headings, making reuse and version comparison predictable:",
    ),
    groups: [
      {
        items: [
          L("1. 角色与定位：AI 扮演什么身份、应具备什么专业背景。", "1. Role: who the AI acts as and what expertise it brings."),
          L("2. 任务与目标：要完成的核心任务与明确的成功标准。", "2. Task & Goal: the core job to do and clear success criteria."),
          L("3. 背景与输入：使用场景、已有素材与需要参考的信息。", "3. Context & Input: scenario, existing material and references."),
          L(
            "4. 约束与边界：必须遵守与禁止的事项、信息范围与禁止编造。",
            "4. Constraints: must-dos, must-nots, scope limits and no-fabrication rules.",
          ),
          L(
            "5. 输出格式：交付物的结构、字段、长度与 Markdown 约定。",
            "5. Output format: structure, fields, length and Markdown conventions.",
          ),
          L("6. 语气与风格：正式/口语、专业/亲切等表达要求。", "6. Tone & Style: formal or casual, professional or friendly, etc."),
          L("7. 示例与反例：期望效果的样例与应避免的情况。", "7. Examples: good samples to imitate and bad ones to avoid."),
          L(
            "8. 执行步骤与自检：模型应按什么步骤思考，以及输出前的自检项。",
            "8. Steps & self-check: the steps the model should follow and checks before answering.",
          ),
        ],
      },
    ],
  },
  {
    id: "revise",
    icon: "wand",
    title: L("修改、对比与版本", "Revise, compare and versions"),
    intro: L(
      "生成完成后可以持续迭代，每次修改都会保存为新版本，旧版本随时可以查看、恢复或对比。",
      "After generation you can keep iterating; every change is saved as a new version, and older versions can be viewed, restored or compared at any time.",
    ),
    groups: [
      {
        heading: L("常用修改方式", "Ways to revise"),
        items: [
          L(
            "快捷操作：补充、加强、精简、改写、纠错、翻译，一键生成新版本。",
            "Quick actions: enrich, strengthen, simplify, rephrase, proofread and translate in one click.",
          ),
          L(
            "自然语言指令：在底部输入框描述想要的变化（如「更正式一点」），Enter 发送。",
            'Natural-language instruction: describe the change you want (e.g. "more formal") and press Enter.',
          ),
          L(
            "手动编辑：打开编辑器直接改正文，支持按模块或整篇编辑，Ctrl/Cmd + S 保存。",
            "Manual edit: edit the text directly by module or as a whole; Ctrl/Cmd + S saves.",
          ),
          L(
            "局部修改：在结构化视图中只针对选中的模块下达指令，其他模块保持不变。",
            "Scoped revision: in Structured view, instruct only the selected modules while the rest stay unchanged.",
          ),
        ],
      },
      {
        heading: L("版本与对比", "Versions and comparison"),
        items: [
          L(
            "版本时间线列出全部版本与来源（首次生成 / 快捷操作 / 指令 / 手动编辑等），可回退到任一旧版本（会生成新版本而不是覆盖）。",
            "The version timeline lists every version with its source (initial, quick action, instruction, manual edit, etc.); restoring creates a new version instead of overwriting history.",
          ),
          L(
            "版本对比展示逐行差异与语义化变更摘要（新增约束、精简、语气迁移、占位符增删等）。",
            "Comparison shows line-level differences plus a semantic summary (new constraints, trims, tone shifts, placeholder changes, etc.).",
          ),
          L(
            "试跑记录会保存每次使用的模型、耗时、Token 用量与回答，可随时回看。",
            "Run history keeps the model, latency, token usage and answer of each test run so you can revisit them.",
          ),
        ],
      },
    ],
  },
  {
    id: "library",
    icon: "book",
    title: L("提示词库", "Prompt Library"),
    intro: L(
      "提示词库把生成的、手动保存的、导入的与外部抓取（含内置模板与开源语料）的提示词集中管理在本机 SQLite 中，可全文搜索、分类浏览、批量维护与导出备份。",
      "The Prompt Library keeps generated, manually saved, imported and crawled prompts (including built-in templates and an open-source corpus) in a local SQLite database, with full-text search, category browsing, batch maintenance and export backup.",
    ),
    groups: [
      {
        heading: L("内容来源与分类", "Sources and categories"),
        items: [
          L(
            "10 大分类：写作文案、编程开发、分析研究、设计创意、翻译润色、学习教学、商业办公、角色扮演、效率工具、通用。",
            "10 categories: Writing, Coding, Analysis & Research, Design & Creativity, Translation & Polish, Learning & Teaching, Business & Office, Role-play, Productivity, General.",
          ),
          L(
            "首次启动（空库）会自动装载 10 条内置示例 + 150 条精编模板（10 个分类各 15 条，带一句话摘要与质量分）+ 开源语料，合计 600 余条，完全离线可用。",
            "On first launch (empty library) the app auto-loads 10 built-in examples + 150 hand-crafted templates (15 per category, each with a one-line summary and quality score) + an open-source corpus — 600+ items in total, fully offline.",
          ),
          L(
            "已有的库升级时只补入新增的精编模板，不会改动你的数据，也不会重复添加同内容条目。",
            "When an existing library is upgraded, only the new templates are added; your data is untouched and identical content is never duplicated.",
          ),
          L(
            "来源分为本应用生成 / 手动保存 / 导入 / 外部抓取 / 内置示例，可按来源筛选与清理。",
            "Items are tagged by source: generated, manually saved, imported, crawled or built-in, and can be filtered or cleared by source.",
          ),
        ],
      },
      {
        heading: L("筛选、维护与备份", "Filter, maintain and back up"),
        items: [
          L(
            "顶部「按分类浏览」按钮显示每个分类的条目数量，点击即可按分类筛选；还可按关键词、来源、标签、收藏与排序方式组合筛选。",
            "The Browse by category chips show item counts per category and filter with one click; combine with keyword, source, tag, favorites and sorting.",
          ),
          L(
            "批量选择后可批量收藏或删除；「管理标签」支持重命名标签；「检查重复内容」可一键清理相同内容的重复条目（保留最早一条）。",
            "Batch-select to favorite or delete; Manage tags renames a tag; Check duplicates removes duplicate items keeping the earliest one.",
          ),
          L(
            "「导出 JSON 备份」可备份全部条目；「导入」支持 JSON 数组、Markdown 多节与纯文本，自动去重并校验长度。",
            "Export JSON backup saves everything; Import accepts JSON arrays, multi-section Markdown and plain text, with automatic dedup and length validation.",
          ),
        ],
      },
    ],
  },
  {
    id: "skill",
    icon: "wand",
    title: L("Skill 工坊", "Skill Workshop"),
    intro: L(
      "Skill 工坊把提示词库里的内容打包成可被 AI 助手直接调用的 Skill 包（SKILL.md + prompts/ + manifest.json + ZIP），也可以从内置来源抓取更多提示词。",
      "Skill Workshop packages prompts from your library into an AI-assistant-ready Skill bundle (SKILL.md + prompts/ + manifest.json + ZIP), and can crawl extra prompts from built-in sources.",
    ),
    groups: [
      {
        heading: L("抓取来源", "Crawl sources"),
        items: [
          L(
            "内置来源：内置离线提示词语料（不联网）、AiShort 社区提示词、ChatGPT-Shortcut 中文词库、Awesome ChatGPT Prompts 英文语料等，可在「抓取来源」中增删改。",
            "Built-in sources include the offline corpus, AiShort community prompts, ChatGPT-Shortcut Chinese prompts and Awesome ChatGPT Prompts — editable in Crawl sources.",
          ),
          L(
            "抓取时实时显示进度与日志，自动遵守 robots.txt、支持增量抓取（已抓过的页面跳过）与失败降级。",
            "Crawling streams progress and logs, respects robots.txt, supports incremental crawls (skip already-fetched pages) and degrades gracefully on failures.",
          ),
        ],
      },
      {
        heading: L("打包为 Skill", "Build a Skill"),
        items: [
          L(
            "在「挑选并打包」页按分类、来源、收藏、关键词筛选要打包的提示词，可调整打包上限（默认 60 条）。",
            "In Pick & pack, filter prompts by category, source, favorites or keyword, and adjust the limit (default 60 items).",
          ),
          L(
            "填写名称与描述后生成 Skill，会自动生成每个提示词文件、SKILL.md 目录与使用说明、manifest.json 清单，并可下载 ZIP。",
            "Name and describe it, then generate: per-prompt files, SKILL.md with directory and usage notes, manifest.json and a downloadable ZIP are created.",
          ),
          L(
            "在「我的 Skill 包」中可预览 SKILL.md、重建（提示词变更后同步更新）或下载 ZIP；包内容保存在本机数据目录。",
            "In My Skill bundles you can preview SKILL.md, rebuild (sync after prompt changes) or download the ZIP; bundles live in your local data directory.",
          ),
        ],
      },
    ],
  },
  {
    id: "models",
    icon: "settings",
    title: L("模型与联网搜索（可选）", "Models & Web search (optional)"),
    intro: L(
      "不配置任何 API Key 也能使用全部核心功能（默认使用内置离线引擎）。希望得到更高质量的生成效果时再配置大模型。",
      "All core features work without any API key (the built-in offline engine is used by default). Configure an LLM when you want higher-quality generation.",
    ),
    groups: [
      {
        heading: L("模型设置", "Model settings"),
        items: [
          L(
            "点击首页右上角「模型设置」→ 选择供应商预设（DeepSeek、通义千问兼容模式、Kimi、OpenAI、Anthropic、Ollama 本地免 Key 等）→ 填写 Base URL / 模型名 / API Key → 「测试连接」→ 保存。",
            "Top-right Model settings → pick a provider preset (DeepSeek, Qwen compatible mode, Kimi, OpenAI, Anthropic, local Ollama without a key…) → fill Base URL / model / API key → Test connection → Save.",
          ),
          L(
            "最多可保存 5 组模型配置并切换当前模型；API Key 以 AES-256-GCM 密文保存，界面只显示掩码。",
            "Up to 5 model configs can be saved and switched; API keys are stored encrypted with AES-256-GCM and shown masked.",
          ),
          L(
            "Ollama 等本地模型可免 Key；点击「拉取模型列表」可读取已安装模型并点选填入。",
            "Local models such as Ollama need no key; click Fetch models to read installed models and fill one in.",
          ),
        ],
      },
      {
        heading: L("联网搜索", "Web search"),
        items: [
          L(
            "在「搜索设置」中配置搜索服务（先配置后再开启搜索会更准确），并设置总量 / 月度上限。",
            "Configure a search service under Search settings (turn search on after configuring it for better results) and set total / monthly limits.",
          ),
          L(
            "开启联网搜索后，系统会用模型生成 1–3 个查询词，把搜索到的外部资料注入提示词；搜索失败或结果为空会自动降级为不搜索并继续生成。",
            "With Web search on, the model plans 1–3 queries and injects the results into the prompt; on failure or empty results it falls back to generating without search.",
          ),
          L(
            "搜索结果只作为参考注入，不改变固定 8 模块结构；引用会校验，缺失引用会在生成结果中标注警告。",
            "Search results are injected as references only and never change the 8-module structure; citations are validated and warnings are shown if missing.",
          ),
        ],
      },
      {
        heading: L("用量与对外 API", "Usage & External API"),
        items: [
          L(
            "「用量」页统计每日 / 每模型 / 每搜索的调用次数与 Token 消耗。",
            "The Usage tab tracks daily calls and token usage per model and per search.",
          ),
          L(
            "「对外 API」默认关闭；启用并创建 API Key 后，本机其他程序可调用生成/修改/试跑接口（带权限范围、过期时间、限流与调用日志）。",
            "External API is off by default; once enabled and given an API key, local programs can call generate / revise / run endpoints with scopes, expiry, rate limits and an audit log.",
          ),
        ],
      },
    ],
  },
  {
    id: "data",
    icon: "shield",
    title: L("数据与隐私", "Data & privacy"),
    intro: L(
      "本应用是本地优先的桌面工具：所有会话、版本、提示词库与 Skill 包都保存在你本机的数据目录中，不会上传到任何第三方；只有当你主动配置并调用大模型 / 搜索服务时，才会把对应请求内容发送给你选择的服务商。",
      "This is a local-first desktop tool: sessions, versions, the Prompt Library and Skill bundles are stored in your local data directory and are never uploaded to third parties. Only when you configure and call an LLM or search service is the relevant request sent to the provider you chose.",
    ),
    groups: [
      {
        heading: L("数据位置", "Where data lives"),
        items: [
          L(
            "安装版默认保存在 %APPDATA%\\PromptCraft（数据库 app.db 为单文件，含 WAL 日志）；可在「数据与维护」查看数据目录。",
            "The installer stores data in %APPDATA%\\PromptCraft (app.db is a single file plus WAL logs); see Data & Maintenance for the data folder.",
          ),
          L(
            "免安装版数据保存在解压目录旁的 PromptCraft-Data / PromptCraft-UserData 中，整个文件夹复制即可迁移。",
            "The portable edition keeps data in PromptCraft-Data / PromptCraft-UserData next to the executable; copy the folder to migrate.",
          ),
          L(
            "API Key 采用 AES-256-GCM 加密保存；对外 API 创建的 Key 只保存哈希，明文仅在创建时显示一次。",
            "API keys are AES-256-GCM encrypted; keys created for the External API are stored as hashes only and shown in plain text once.",
          ),
        ],
      },
      {
        heading: L("备份与维护", "Backup and maintenance"),
        items: [
          L(
            "「数据与维护」支持创建备份包（数据库 + 设置 + Skill 清单）、从备份恢复、导出数据与诊断快照。",
            "Data & Maintenance can create a backup bundle (database + settings + Skill manifest), restore from a backup, and export data or a diagnostic snapshot.",
          ),
          L(
            "可查看日志、内存、CPU、运行时长与 Skill 目录状态；日志过大时可清理旧日志。",
            "It shows logs, memory, CPU, uptime and Skill folder status; old logs can be cleared when they grow large.",
          ),
          L(
            "界面语言与主题保存在本机浏览器存储中：切换 English 时整页界面与内置帮助会切换，用户自己的内容（需求、提示词正文、回答、库内条目）保持原文。",
            "UI language and theme are stored locally: switching to English translates the whole interface and built-in help, while your own content (requests, prompt bodies, answers, library items) stays as written.",
          ),
        ],
      },
    ],
  },
  {
    id: "shortcuts",
    icon: "search",
    title: L("快捷键", "Shortcuts"),
    intro: L("以下快捷键在对应输入框聚焦时生效：", "These shortcuts work while the matching input is focused:"),
    groups: [
      {
        items: [
          L(
            "Ctrl/Cmd + Enter：首页提交原始需求、会话页重新分析、编辑提示词时保存修改。",
            "Ctrl/Cmd + Enter: submit the request on Home, re-analyze in a session, save an edited prompt.",
          ),
          L("Enter：发送修改指令或执行当前输入（在修改指令框内）。", "Enter: send a revision instruction (in the instruction box)."),
          L("Ctrl/Cmd + S：在手动编辑器中保存当前修改。", "Ctrl/Cmd + S: save changes in the manual editor."),
          L("Esc：关闭弹窗 / 设置抽屉 / 取消当前输入。", "Esc: close a dialog or the settings drawer, or cancel the current input."),
          L("Tab / Shift + Tab：在弹窗内循环切换可聚焦元素。", "Tab / Shift + Tab: cycle through focusable elements inside a dialog."),
        ],
      },
    ],
  },
  {
    id: "faq",
    icon: "info",
    title: L("常见问题", "FAQ"),
    groups: [
      {
        items: [
          L(
            "问：没有 API Key 可以用吗？ 答：可以。默认使用内置离线引擎，分析、追问、生成、修改、试跑、提示词库与 Skill 工坊全部可用，不联网不产生费用。",
            "Q: Can I use it without an API key? A: Yes. The built-in offline engine handles analysis, clarifying, generation, revision, test runs, the Prompt Library and Skill Workshop offline at no cost.",
          ),
          L(
            "问：为什么追问的问题和我的需求不完全对应？ 答：追问只针对影响生成质量的关键信息（目标、输出格式、读者、约束等）；已明确的会跳过，回答或用默认假设后都会写入提示词。",
            "Q: Why don't the questions match my request exactly? A: They target key information that affects quality (goal, output format, audience, constraints). Known items are skipped and every answer or default assumption is written into the prompt.",
          ),
          L(
            "问：生成的提示词可以修改吗？ 答：可以。快捷操作、自然语言指令、手动编辑、局部修改都可以，每次都会形成新版本，旧版本可回退与对比。",
            "Q: Can I edit the generated prompt? A: Yes — quick actions, natural-language instructions, manual editing and scoped edits all create new versions; older versions can be restored and compared.",
          ),
          L(
            "问：英文界面下为什么有些内容还是中文？ 答：界面文案与内置帮助会切换为英文，但你自己输入的需求、生成的提示词正文、回答与提示词库条目属于用户内容，按设计保持原文。",
            "Q: Why is some text still Chinese in English mode? A: Interface labels and built-in help switch to English, but your requests, generated prompt bodies, answers and library items are user content and intentionally stay as written.",
          ),
          L(
            "问：提示词库里的内置内容可以删除吗？ 答：可以。可按来源筛选后批量删除或「清空外部抓取」；内置模板可在「卸载/装载内置模板与语料」中按需重新装载。",
            "Q: Can I delete built-in library items? A: Yes. Filter by source and batch-delete or Clear crawled items; built-in templates can be re-loaded any time with Load built-in templates & corpus.",
          ),
          L(
            "问：数据存在哪里？怎么备份或换电脑？ 答：本机数据目录下的 app.db，可在「数据与维护」创建备份包；免安装版直接复制整个文件夹即可迁移。",
            "Q: Where is my data and how do I back up or migrate? A: In app.db inside the local data folder; create a backup bundle in Data & Maintenance, or copy the whole folder for the portable edition.",
          ),
          L(
            "问：更新或构建失败怎么办？ 答：安装版「资源与关于」可检查更新；便携版与测试环境自动更新已禁用，请手动下载新版本。操作前建议先创建一份备份包。",
            "Q: What if an update or build fails? A: The installer edition can check for updates under About & Resources; the portable and test builds have auto-update disabled — download the new version manually and create a backup first.",
          ),
        ],
      },
    ],
  },
];

/** 首次启动的新手引导（4 步，可跳过，可随时重看） */
export const TOUR_STEPS: TourStep[] = [
  {
    icon: "sparkle",
    title: L("欢迎使用提示词工坊", "Welcome to PromptCraft"),
    body: L(
      "这是一款本地优先的 AI 提示词工作台：用一句话描述任务，它会先问少量带选项的小问题补齐信息，再按固定 8 模块结构生成可直接复制的提示词。",
      "A local-first AI prompt workbench: describe your task in one sentence, answer a few short multiple-choice questions, and get a copy-ready prompt in a fixed 8-module structure.",
    ),
    tips: [
      L(
        "不配置任何 API Key 也能完整使用（内置离线引擎），不联网、不产生费用。",
        "Fully usable without any API key via the built-in offline engine — offline and free.",
      ),
      L(
        "所有数据保存在本机，界面可在右上角切换中文 / English。",
        "All data stays on your device; switch 中文 / English from the top-right corner.",
      ),
    ],
  },
  {
    icon: "list",
    title: L("输入需求 → 回答追问 → 得到提示词", "Describe → Clarify → Get a prompt"),
    body: L(
      "在首页输入框写清「让 AI 做什么、给谁看、有什么要求」，按 Ctrl/Cmd + Enter 或点击「开始生成提示词」。信息不够时会先追问 1–2 轮，之后生成包含角色、任务、背景、约束、输出格式、语气、示例与步骤自检的 8 模块提示词。",
      "Type what the AI should do, for whom and under what constraints on Home, then press Ctrl/Cmd + Enter or click Generate. If details are missing it asks 1–2 rounds of quick questions, then produces the 8-module prompt: role, task, context, constraints, format, tone, examples and steps/self-check.",
    ),
    tips: [
      L(
        "示例按钮可一键填入；可选开启联网搜索注入外部资料。",
        "Example chips fill in a sample; optional Web search adds external references.",
      ),
      L("8 模块结构固定，便于复用、比较与版本管理。", "The 8-module structure is fixed for easy reuse, comparison and versioning."),
    ],
  },
  {
    icon: "wand",
    title: L("修改、对比、试跑与版本", "Revise, compare, test-run and version"),
    body: L(
      "在结果页可以继续用快捷操作、自然语言指令或手动编辑修改提示词，每次修改都会保存为新版本；版本时间线支持回退与逐行 + 语义对比；点击「试跑」可直接验证效果并记录用时与 Token 用量。",
      "On the result page keep revising with quick actions, natural-language instructions or manual edits — each change becomes a new version. The version timeline supports restore and line-level plus semantic comparison; Test run checks the result and records latency and tokens.",
    ),
  },
  {
    icon: "book",
    title: L("提示词库与 Skill 工坊", "Prompt Library & Skill Workshop"),
    body: L(
      "提示词库内置 600+ 条完全离线的内容（10 条示例 + 150 条精编模板 + 开源语料），覆盖 10 大分类，可按分类数量浏览、搜索、收藏、批量维护与导入导出；Skill 工坊可把提示词打包成带 SKILL.md 与 ZIP 的 Skill，也能从未联网来源抓取新提示词。",
      "The Prompt Library ships with 600+ fully offline items (10 examples + 150 hand-crafted templates + an open-source corpus) across 10 categories, with category counts, search, favorites, batch maintenance and import/export. Skill Workshop packs prompts into a Skill with SKILL.md and a ZIP, and can crawl new prompts from built-in sources.",
    ),
    tips: [
      L(
        "右上角「使用帮助」随时打开帮助中心，也能重新查看本引导。",
        "Open Help any time from the top bar to read the Help Center or replay this tour.",
      ),
    ],
  },
];
