/**
 * Mock 适配器（仅测试/离线 E2E 使用，MOCK_LLM=1 时可用）。
 * 根据请求中的模板标识与场景脚本返回固定/脚本化输出，不发起网络请求。
 */
import {
  LlmConfigInternal,
  LlmError,
  LlmMessage,
  StreamRequest,
  type CompleteRequest,
  type CompleteResult,
  type ListModelsResult,
  type StreamChunk,
  type ToolCall,
} from "./types";

export interface MockScenario {
  /** analyze：返回的 JSON 对象（可为函数按输入生成） */
  analyze?: any | ((rawInput: string) => any);
  /** generate：返回的 8 模块 Markdown（或函数按输入生成）；chunks 可选分片 */
  generate?: string | ((rawInput: string, opts: { lang: string }) => string);
  generateChunks?: string[];
  /** generateMissing：故意缺失某些模块（测试结构修复） */
  missingModules?: string[];
  repairModules?: Array<{ key: string; title?: string; body: string }>;
  /** revise：返回 JSON 对象 */
  revise?: any | ((op: string, instruction: string, scope: string) => any);
  /** search 规划 */
  searchPlan?: any;
  /** search 规划的原始文本（用于测试非法输出） */
  searchPlanRaw?: string;
  /** 试跑回答 */
  runAnswer?: string | ((system: string, user: string) => string);
  /** 试跑第一轮返回工具调用 */
  runToolCall?: { name: string; arguments: string };
  /** 自定义错误 */
  error?: { code: string; status?: number; match?: string };
  /** 流式分片延迟（ms） */
  chunkDelayMs?: number;
  /** 不含 usage（测试估算） */
  omitUsage?: boolean;
}

let currentScenario: MockScenario = {};
export function setMockScenario(s: MockScenario) {
  currentScenario = { ...s };
}
export function resetMockScenario() {
  currentScenario = {};
}
export function getMockScenario(): MockScenario {
  return currentScenario;
}

function lastUserAndSystem(messages: LlmMessage[]): { system: string; user: string } {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
  const user = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
  return { system, user };
}

function detectStage(messages: LlmMessage[]): string {
  const all = messages.map((m) => m.content).join("\n");
  if (all.includes("提示词需求分析器") || all.includes('"brief_draft"')) return "analyze";
  if (all.includes("资深提示词工程师")) return "generate";
  if (all.includes("提示词的编辑器的执行引擎") || all.includes("提示词编辑器的执行引擎")) return "revise";
  if (all.includes("结构修复器")) return "repair";
  if (all.includes("联网搜索查询规划器")) return "search";
  if (messages.length === 1 && messages[0].content === "ping") return "test";
  return "run";
}

function extractRawInput(user: string): string {
  const m = /\[原始需求\]\n([\s\S]*?)(?:\n\n\[|$)/.exec(user);
  return m ? m[1].trim() : user.trim();
}

function builtinAnalyze(rawInput: string): any {
  const text = rawInput.trim();
  const hasInline = /不要追问|直接生成|不用问了/.test(text);
  const rich =
    text.length >= 60 &&
    /(Markdown|markdown|JSON|json|表格|列表|文档)/.test(text) &&
    /(字|以内|左右|不超过)/.test(text) &&
    /(语气|口吻|风格)/.test(text);
  const slots = [
    { key: "goal", status: "missing", value: "", source: "none", note: "" },
    { key: "audience", status: "missing", value: "", source: "none", note: "" },
    { key: "background", status: "missing", value: "", source: "none", note: "" },
    { key: "constraints", status: "missing", value: "", source: "none", note: "" },
    { key: "output_format", status: "missing", value: "", source: "none", note: "" },
    { key: "length", status: "missing", value: "", source: "none", note: "" },
    { key: "tone_style", status: "missing", value: "", source: "none", note: "" },
  ];
  const set = (key: string, status: string, value: string, source = "user", note = "") => {
    const s = slots.find((x) => x.key === key)!;
    s.status = status;
    s.value = value;
    s.source = source;
    s.note = note;
  };
  const lower = text.toLowerCase();
  const isWeekly = /周报/.test(text);
  const isXhs = /小红书|文案|咖啡机/.test(text);
  const isCode = /代码|函数|function|优化/.test(text);

  if (text.length >= 10) {
    set(
      "goal",
      rich || isWeekly || isXhs || isCode ? "confirmed" : "partial",
      isWeekly ? "撰写本周工作周报" : isXhs ? "撰写小红书推广文案" : isCode ? "优化给定代码" : text.slice(0, 40),
    );
  }
  if (/(领导|老板|同事|团队|客户|年轻人|上班族|读者|给.*看|面向)/.test(text))
    set("audience", "confirmed", /年轻人|上班族/.test(text) ? "年轻上班族" : /领导/.test(text) ? "直属领导" : "同事或团队内部");
  if (/(这周|本周|登录模块|修了|评审会|咖啡机|function|代码)/.test(text)) set("background", "confirmed", text.slice(0, 120));
  const constraints: string[] = [];
  if (/不要编造|不编造|不虚构/.test(text)) constraints.push("不编造未提供的数据与事实");
  if (/不要问|不追问/.test(text)) constraints.push("一次性直接给出结果");
  if (constraints.length || rich) set("constraints", "confirmed", constraints.join("；") || "不编造未提供的数据与事实");
  if (/(Markdown|markdown|JSON|json|表格|列表|文档)/.test(text))
    set("output_format", "confirmed", (text.match(/(Markdown|JSON|json|表格|列表|文档)/)?.[0] ?? "Markdown") + " 格式");
  else if (isWeekly || isXhs || isCode) set("output_format", "partial", "按任务默认结构", "user", "未明确输出形式");
  if (/(\d+\s*字|字以内|字左右|不超过\s*\d+)/.test(text))
    set("length", "confirmed", text.match(/不超过\s*\d+\s*字|\d+\s*字以内|\d+\s*字左右/)?.[0] ?? "500 字以内");
  if (/(语气|口吻|风格|活泼|客观|正式|简洁)/.test(text))
    set("tone_style", "confirmed", /活泼/.test(text) ? "活泼、亲切" : /客观/.test(text) ? "客观、简洁" : "简洁客观");

  if (hasInline) {
    // 用户明确不追问：所有缺失按默认补齐
    for (const s of slots) if (s.status === "missing") s.status = "confirmed";
  }

  const questions: any[] = [];
  const addQ = (slot: string, label: string, question: string, type: string, options: any[], def: string, reason: string) => {
    questions.push({
      slot,
      label,
      question,
      type,
      options,
      default: def,
      required: slot === "goal" || slot === "output_format",
      reason,
      placeholder: type === "text" ? "请输入" : "",
    });
  };
  if (slots.find((s) => s.key === "goal")!.status !== "confirmed") {
    addQ(
      "goal",
      "周报用途",
      isWeekly ? "这份周报主要想达到什么目的？" : "你希望这份内容重点达成什么效果？",
      "single",
      [
        { value: "清楚传达信息（默认）", recommended: true },
        { value: "说服或争取支持", recommended: false },
        { value: "展示专业能力", recommended: false },
        { value: "其他", recommended: false },
      ],
      "清楚传达信息（默认）",
      "决定提示词的核心目标写法",
    );
  }
  if (slots.find((s) => s.key === "audience")!.status !== "confirmed") {
    addQ(
      "audience",
      "目标读者",
      "这份内容主要给谁看？",
      "single",
      [
        { value: "直属领导（默认）", recommended: true },
        { value: "同事或团队内部", recommended: false },
        { value: "公开发布的读者", recommended: false },
        { value: "其他", recommended: false },
      ],
      "直属领导（默认）",
      "决定语气与详略",
    );
  }
  if (slots.find((s) => s.key === "output_format")!.status !== "confirmed") {
    addQ(
      "output_format",
      "输出形式",
      "你希望输出成什么形式？",
      "single",
      [
        { value: "结构清晰的 Markdown 文档（默认）", recommended: true },
        { value: "简短列表", recommended: false },
        { value: "表格", recommended: false },
        { value: "其他", recommended: false },
      ],
      "结构清晰的 Markdown 文档（默认）",
      "决定输出格式模块",
    );
  }
  if (slots.find((s) => s.key === "constraints")!.status !== "confirmed") {
    addQ(
      "constraints",
      "约束要求",
      "有没有必须遵守的要求或不能出现的内容？",
      "multiple",
      [
        { value: "不编造未提供的数据与事实", recommended: true },
        { value: "不出现特定词汇（如竞品名）", recommended: false },
        { value: "必须保留已有结构或格式", recommended: false },
        { value: "控制篇幅", recommended: false },
      ],
      "不编造未提供的数据与事实",
      "决定约束与规则模块",
    );
  }
  if (slots.find((s) => s.key === "length")!.status !== "confirmed") {
    addQ(
      "length",
      "篇幅长度",
      "希望篇幅多长？",
      "single",
      [
        { value: "500 字以内（默认）", recommended: true },
        { value: "300 字以内", recommended: false },
        { value: "800 字左右", recommended: false },
        { value: "不限，讲清楚即可", recommended: false },
      ],
      "500 字以内（默认）",
      "决定篇幅要求",
    );
  }
  if (slots.find((s) => s.key === "tone_style")!.status !== "confirmed") {
    addQ(
      "tone_style",
      "语气风格",
      "希望是什么语气风格？",
      "single",
      [
        { value: "客观简洁（默认）", recommended: true },
        { value: "正式书面", recommended: false },
        { value: "轻松口语", recommended: false },
        { value: "热情有感染力", recommended: false },
      ],
      "客观简洁（默认）",
      "决定语气与风格模块",
    );
  }

  const brief_draft = {
    goal: {
      value: slots.find((s) => s.key === "goal")!.value || "",
      source: slots.find((s) => s.key === "goal")!.source === "user" ? "user" : "inferred",
      confidence: 80,
    },
    audience: {
      value: slots.find((s) => s.key === "audience")!.value || "",
      source: slots.find((s) => s.key === "audience")!.status === "confirmed" ? "user" : "default",
      confidence: 70,
    },
    background: { value: slots.find((s) => s.key === "background")!.value || text, source: "user", confidence: 95 },
    constraints: [{ value: "不编造未提供的数据与事实", source: "inferred", hard: true, confidence: 80 }],
    outputFormat: {
      value: slots.find((s) => s.key === "output_format")!.value || "结构清晰的 Markdown 文档",
      source: "inferred",
      confidence: 75,
    },
    toneStyle: { value: slots.find((s) => s.key === "tone_style")!.value || "客观简洁", source: "inferred", confidence: 70 },
    length: { value: slots.find((s) => s.key === "length")!.value || "500 字左右", source: "inferred", confidence: 70 },
    assumptions: ["未确认的信息按合理默认处理"],
    openQuestions: [],
  };

  const lang = /^[\x00-\x7F\s]+$/.test(text) ? "en" : "zh-CN";
  return {
    task: {
      domain: isCode || /python|代码|script|函数/.test(lower) ? "coding" : isXhs ? "writing" : "writing",
      action: /翻译/.test(text)
        ? "translate"
        : /润色|改写/.test(text)
          ? "rewrite"
          : /优化/.test(text)
            ? "optimize"
            : /总结/.test(text)
              ? "summarize"
              : /分析/.test(text)
                ? "analyze"
                : "create",
      subject: isWeekly ? "本周工作周报" : isXhs ? "便携咖啡机小红书文案" : isCode ? "代码优化" : text.slice(0, 16),
      language: lang,
    },
    slots,
    ambiguities: isWeekly && !/领导|团队|读者/.test(text) ? [{ description: "周报提交对象不明确", options: ["直属领导", "团队成员"] }] : [],
    decision: questions.length === 0 ? "generate" : "ask",
    questions: hasInline ? [] : questions,
    brief_draft,
  };
}

function builtinGenerate(rawInput: string, lang: string): string {
  const topic = /周报/.test(rawInput)
    ? "本周工作周报"
    : /咖啡机|小红书/.test(rawInput)
      ? "便携咖啡机小红书文案"
      : /代码|function/.test(rawInput)
        ? "代码优化"
        : "任务执行";
  if (lang === "en") {
    return [
      `# ${topic} · Prompt`,
      "",
      "## 1. Role & Positioning",
      "",
      "You are a senior specialist with strong practical experience, known for clear structure and fact-based writing.",
      "",
      "## 2. Task & Objective",
      "",
      "Complete the following task based on the provided background: " + rawInput.slice(0, 200),
      "- Deliver a directly usable result.",
      "- Keep all statements grounded in the provided facts.",
      "",
      "## 3. Context & Background",
      "",
      "- Input requirement: " + rawInput.slice(0, 300),
      "- Assumption: missing details are marked with placeholders instead of being invented.",
      "",
      "## 4. Constraints & Rules",
      "",
      "1. Do not fabricate data, names, dates, or facts that are not provided.",
      "2. Follow the requested output format strictly.",
      "3. Use {{topic}} only when a concrete value is required and missing.",
      "",
      "## 5. Output Format",
      "",
      "Return a well-structured Markdown document with headings, short paragraphs, and bullet lists where helpful.",
      "",
      "## 6. Tone & Style",
      "",
      "- Concise, objective, and professional.",
      "- Prefer short sentences and concrete wording.",
      "",
      "## 7. Examples",
      "",
      "Example format (fictional data):",
      "",
      "```markdown",
      "# Title",
      "## Section",
      "- Key point",
      "```",
      "",
      "## 8. Execution Steps & Self-Check",
      "",
      "Steps:",
      "1. Read the context and list all available facts.",
      "2. Draft the content following the output format.",
      "3. Check against each constraint before answering.",
      "",
      "Self-check:",
      "- No fabricated facts?",
      "- Format and length respected?",
    ].join("\n");
  }
  const lines = [
    `# ${topic} · 提示词`,
    "",
    "## 1. 角色与定位",
    "",
    `你是一名经验丰富的内容与文案专家，擅长围绕"${topic}"产出结构清晰、事实准确、可直接使用的内容。`,
    "",
    "## 2. 任务与目标",
    "",
    `根据下方背景完成"${topic}"：${rawInput.slice(0, 160)}`,
    "- 给出清晰、可直接使用的成果。",
    "- 所有内容有据可依，不夸大、不编造。",
    "",
    "## 3. 背景与上下文",
    "",
    `- 原始信息：${rawInput.slice(0, 300)}`,
    "- 假设：未提供的具体数据、日期或名称，以 {{占位符}} 标注，不自行编造。",
    "",
    "## 4. 约束与规则",
    "",
    "1. 不编造未在背景中提供的数据、日期、人名或成果。",
    "2. 严格遵循第 5 节规定的输出格式与结构。",
    "3. 信息缺失处使用 {{占位符}} 或明确说明，不得臆测。",
    "4. 全文语言与用户原始需求保持一致。",
    "",
    "## 5. 输出格式",
    "",
    "使用 Markdown 文档输出：",
    "- 一级标题概括主题，二级标题分节。",
    "- 要点使用无序或有序列表，每项简洁明了。",
    "- 需要具体信息但背景未提供时，写 `{{待补充信息}}`。",
    "",
    "## 6. 语气与风格",
    "",
    "- 客观、简洁、专业，避免口语化和空泛形容词。",
    "- 使用短句，重点突出，不使用感叹号堆砌情绪。",
    "",
    "## 7. 参考示例",
    "",
    "（示例数据为虚构，仅示意格式）",
    "",
    "```markdown",
    "# 标题",
    "",
    "## 第一部分",
    "- 要点一",
    "- 要点二",
    "```",
    "",
    "## 8. 执行步骤与自检",
    "",
    "步骤：",
    "1. 通读背景信息，列出所有可用事实。",
    "2. 按第 5 节格式组织内容并逐条落实第 4 节约束。",
    "3. 输出前完成自检。",
    "",
    "自检：",
    "- 是否只使用了背景中出现的事实？",
    "- 是否遵守了输出格式与篇幅要求？",
    "- 占位符是否已标注且未编造具体数据？",
  ];
  return lines.join("\n");
}

function builtinRevise(op: string, instruction: string, scope: string, user: string): any {
  const current = /\[当前提示词\]\n([\s\S]*?)\n\n\[本次修改操作\]/.exec(user)?.[1] ?? "";
  const blocks = current.split(/^##\s+\d+\.\s*/m).slice(1);
  const keys = ["role", "task", "context", "constraints", "format", "tone", "examples", "steps"];
  const bodies: Record<string, string> = {};
  blocks.forEach((b, i) => {
    const nl = b.indexOf("\n");
    if (nl > 0 && keys[i]) bodies[keys[i]] = b.slice(nl + 1).trim();
  });

  if (op === "instruction" && /(微信|发送邮件|发到|实时联网|自动发送|调用接口)/.test(instruction)) {
    return {
      summary: "该要求超出提示词能力范围",
      need_clarify: true,
      clarify_question: "我无法直接发送消息，你希望改成在提示词里补充排版或语气要求吗？",
      changes: [],
    };
  }
  if (op === "instruction" && /(好一点|改好一点|优化一下)$/.test(instruction.trim())) {
    return {
      summary: "修改要求不够明确",
      need_clarify: true,
      clarify_question: "希望从哪方面改好：更正式、更简洁，还是更具体？",
      changes: [],
    };
  }
  if (op === "translate") {
    return {
      summary: "已翻译为 English，8 个模块标题同步切换",
      need_clarify: false,
      clarify_question: "",
      changes: keys.map((k) => ({
        key: k,
        title: k,
        body: `（English translation of ${k}）\n\nYou are a senior expert. Follow the requirement carefully and keep all facts grounded.\n\n- Keep the structure and constraints.\n- Use {{placeholder}} for missing concrete values.`,
      })),
    };
  }
  if (op === "simplify") {
    const target = scope.startsWith("module:") ? scope.slice(7).split(",") : keys;
    return {
      summary: `已精简：${target.join("、")}`,
      need_clarify: false,
      clarify_question: "",
      changes: target.map((k) => ({
        key: k,
        title: k,
        body: (bodies[k] ?? "内容").split("\n").filter(Boolean).slice(0, 2).join("\n").slice(0, 60) + "\n- [补充] 保留核心要求",
      })),
    };
  }
  if (op === "complete") {
    // 补全中断生成：对缺失/为空的模块以及对包含“待补充”占位的模块，用内置 8 模块规范文本补齐
    const keys = ["role", "task", "context", "constraints", "format", "tone", "examples", "steps"];
    const gap = builtinGenerate("完整内容", "zh-CN");
    const headingRe = new RegExp("^##\\s*\\d+\\.\\s*[^\\n]*\\n", "m");
    const parts = gap.split(headingRe).slice(1);
    const changes: any[] = [];
    keys.forEach((k, i) => {
      const cur = (bodies[k] ?? "").trim();
      if (!cur || /（待补充/.test(cur)) changes.push({ key: k, title: k, body: (parts[i] ?? "补齐内容。").trim() });
    });
    return { summary: "已补全缺失模块，恢复完整 8 模块结构", need_clarify: false, clarify_question: "", changes };
  }
  if (op === "enrich" || op === "strengthen" || op === "rephrase" || op === "proofread") {
    const target = scope.startsWith("module:") ? scope.slice(7).split(",") : ["constraints", "steps"];
    const extra: Record<string, string> = {
      enrich: "\n- [补充] 补充关键信息：明确交付对象与使用场景。",
      strengthen: "\n- [加强] 每条要求必须可检查、可验证，禁止含糊表述。",
      rephrase: "\n- 使用更清晰专业的书面表达，不改变原有语义。",
      proofread: "\n- 已修正标点与表述，确保前后一致。",
      complete: "\n- 已补全缺失内容，保持与既有模块风格一致。",
    };
    return {
      summary: `${op === "enrich" ? "已补充" : op === "strengthen" ? "已加强" : op === "rephrase" ? "已改写" : op === "proofread" ? "已纠错" : "已补全"}：${target.join("、")}`,
      need_clarify: false,
      clarify_question: "",
      changes: target.map((k) => ({ key: k, title: k, body: (bodies[k] ?? "内容") + (extra[op] ?? "") })),
    };
  }
  // instruction
  const addConstraint = /(不超过|不能超过|禁止|必须|不要|加上|增加|加一条)/.test(instruction);
  if (addConstraint) {
    return {
      summary: `按要求更新了约束：${instruction.slice(0, 20)}`,
      need_clarify: false,
      clarify_question: "",
      changes: [
        {
          key: "constraints",
          title: "constraints",
          body: (bodies.constraints ?? "- 不编造事实") + `\n- ${instruction.replace(/^加一条[:：]?/, "").trim()}`,
        },
      ],
    };
  }
  return {
    summary: `按指令修改了任务与语气：${instruction.slice(0, 20)}`,
    need_clarify: false,
    clarify_question: "",
    changes: [
      { key: "tone", title: "tone", body: (bodies.tone ?? "- 客观简洁") + `\n- 调整方向：${instruction.slice(0, 40)}` },
      { key: "task", title: "task", body: (bodies.task ?? "完成任务") + `\n- 额外要求：${instruction.slice(0, 60)}` },
    ],
  };
}

export async function mockComplete(_cfg: LlmConfigInternal, req: CompleteRequest): Promise<CompleteResult> {
  const started = Date.now();
  const sc = currentScenario;
  const { system, user } = lastUserAndSystem(req.messages);
  const stage = detectStage(req.messages);
  const raw = extractRawInput(user);

  if (sc.error && (!sc.error.match || user.includes(sc.error.match) || raw.includes(sc.error.match))) {
    throw new LlmError(sc.error.code, "mock error", { httpStatus: sc.error.status ?? 500 });
  }
  if (sc.chunkDelayMs) await delay(sc.chunkDelayMs);

  if (stage === "analyze") {
    const obj = sc.analyze !== undefined ? (typeof sc.analyze === "function" ? sc.analyze(raw) : sc.analyze) : builtinAnalyze(raw);
    const text = JSON.stringify(obj);
    return {
      text,
      toolCalls: [],
      promptTokens: 800,
      completionTokens: 300,
      usageEstimated: false,
      latencyMs: Date.now() - started,
      finishReason: "stop",
    };
  }
  if (stage === "generate") {
    const lang = /\[输出语言\]\n(en)/.exec(user)?.[1] ?? "zh-CN";
    let text =
      sc.generate !== undefined
        ? typeof sc.generate === "function"
          ? sc.generate(raw, { lang })
          : sc.generate
        : builtinGenerate(raw, lang);
    if (sc.missingModules && sc.missingModules.length > 0) {
      for (const key of sc.missingModules) {
        const re = new RegExp(`##\\s*\\d+\\.\\s*[^\\n]*\\n[\\s\\S]*?(?=\\n##\\s*\\d+\\.|$)`, "m");
        // 按顺序移除指定 key 对应编号模块
        const idx = ["role", "task", "context", "constraints", "format", "tone", "examples", "steps"].indexOf(key) + 1;
        const re2 = new RegExp(`##\\s*${idx}\\.\\s*[^\\n]*\\n[\\s\\S]*?(?=\\n##\\s*\\d+\\.|$)`, "m");
        text = text.replace(re2, "");
        void re;
      }
    }
    return {
      text,
      toolCalls: [],
      promptTokens: 900,
      completionTokens: 700,
      usageEstimated: false,
      latencyMs: Date.now() - started,
      finishReason: "stop",
    };
  }
  if (stage === "repair") {
    const mods = sc.repairModules ?? [
      { key: "examples", body: "（示例数据为虚构）\n\n```markdown\n# 示例标题\n- 要点\n```" },
      { key: "steps", body: "步骤：\n1. 阅读背景。\n2. 按要求输出。\n\n自检：\n- 是否遵守约束？" },
    ];
    return {
      text: JSON.stringify({ modules: mods }),
      toolCalls: [],
      promptTokens: 300,
      completionTokens: 200,
      usageEstimated: false,
      latencyMs: Date.now() - started,
      finishReason: "stop",
    };
  }
  if (stage === "search") {
    if (sc.searchPlanRaw !== undefined) {
      return {
        text: sc.searchPlanRaw,
        toolCalls: [],
        promptTokens: 200,
        completionTokens: 80,
        usageEstimated: false,
        latencyMs: Date.now() - started,
        finishReason: "stop",
      };
    }
    const plan = sc.searchPlan ?? {
      needs_search: true,
      queries: [{ query: (raw.slice(0, 30) || "test") + " 最新 信息", reason: "补充时效信息", recency: "latest" }],
    };
    return {
      text: JSON.stringify(plan),
      toolCalls: [],
      promptTokens: 200,
      completionTokens: 80,
      usageEstimated: false,
      latencyMs: Date.now() - started,
      finishReason: "stop",
    };
  }
  if (stage === "revise") {
    const op = /\[本次修改操作\]\noperation = ([^\n]+)/.exec(user)?.[1]?.trim() ?? "instruction";
    const scope = /scope = ([^\n]+)/.exec(user)?.[1]?.trim() ?? "all";
    const instruction = /instruction = ([^\n]*)/.exec(user)?.[1]?.trim() ?? "";
    const obj =
      sc.revise !== undefined
        ? typeof sc.revise === "function"
          ? sc.revise(op, instruction, scope)
          : sc.revise
        : builtinRevise(op, instruction, scope, user);
    return {
      text: JSON.stringify(obj),
      toolCalls: [],
      promptTokens: 700,
      completionTokens: 400,
      usageEstimated: false,
      latencyMs: Date.now() - started,
      finishReason: "stop",
    };
  }
  if (stage === "test") {
    return {
      text: "pong",
      toolCalls: [],
      promptTokens: 5,
      completionTokens: 1,
      usageEstimated: false,
      latencyMs: Date.now() - started,
      finishReason: "stop",
    };
  }
  // run（试跑）或其它
  const answer =
    sc.runAnswer !== undefined
      ? typeof sc.runAnswer === "function"
        ? sc.runAnswer(system, user)
        : sc.runAnswer
      : "## 本周完成\n\n- 完成用户登录模块开发并自测通过。\n- 修复 3 个缺陷，均已验证。\n- 参加 2 次评审会，确认下周计划。\n\n## 问题与风险\n\n- 暂无阻塞风险。\n\n## 下周计划\n\n- {{下周计划}}";
  const usage = sc.omitUsage ? {} : { prompt_tokens: 412, completion_tokens: 128 };
  return {
    text: answer,
    toolCalls: [],
    promptTokens: (usage as any).prompt_tokens ?? null,
    completionTokens: (usage as any).completion_tokens ?? null,
    usageEstimated: sc.omitUsage ? true : false,
    latencyMs: Date.now() - started,
    finishReason: "stop",
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function* mockStream(_cfg: LlmConfigInternal, req: StreamRequest): AsyncGenerator<StreamChunk> {
  const sc = currentScenario;
  const { system, user } = lastUserAndSystem(req.messages);
  const stage = detectStage(req.messages);
  const raw = extractRawInput(user);
  if (sc.error) throw new LlmError(sc.error.code, "mock error", { httpStatus: sc.error.status ?? 500 });

  if (stage === "generate" || stage === "run" || stage === "test") {
    if (stage === "generate") {
      const lang = /\[输出语言\]\n(en)/.exec(user)?.[1] ?? "zh-CN";
      let text =
        sc.generate !== undefined
          ? typeof sc.generate === "function"
            ? sc.generate(raw, { lang })
            : sc.generate
          : builtinGenerate(raw, lang);
      if (sc.missingModules && sc.missingModules.length > 0) {
        for (const key of sc.missingModules) {
          const idx = ["role", "task", "context", "constraints", "format", "tone", "examples", "steps"].indexOf(key) + 1;
          const re2 = new RegExp(`##\\s*${idx}\\.\\s*[^\\n]*\\n[\\s\\S]*?(?=\\n##\\s*\\d+\\.|$)`, "m");
          text = text.replace(re2, "");
        }
      }
      const chunks = sc.generateChunks ?? splitText(text, 24);
      let i = 0;
      for (const ch of chunks) {
        if (req.signal?.aborted) throw new LlmError("ABORTED", "aborted", { abortedByUser: true });
        if (sc.chunkDelayMs) await delay(sc.chunkDelayMs);
        yield { type: "text", text: ch };
        i++;
      }
      void i;
      if (!sc.omitUsage) yield { type: "usage", promptTokens: 900, completionTokens: 700 };
      yield { type: "done", finishReason: "stop" };
      return;
    }
    // run / test / 其它
    if (stage === "run" && req.tools && req.tools.length > 0 && sc.runToolCall && !req.messages.some((m) => m.role === "tool")) {
      const tc: ToolCall = { id: "call_mock_1", name: sc.runToolCall.name, arguments: sc.runToolCall.arguments };
      yield { type: "tool_call", ...tc };
      yield { type: "done", finishReason: "tool_calls" };
      return;
    }
    let answer: string;
    if (stage === "test") answer = "pong";
    else if (stage === "run" && sc.runAnswer !== undefined)
      answer = typeof sc.runAnswer === "function" ? sc.runAnswer(system, user) : sc.runAnswer;
    else if (stage === "run")
      answer =
        "已收到工具搜索结果。\n\n" +
        "这是一份基于提示词生成的试跑回答示例：\n\n- 本周完成了用户登录模块开发；\n- 修复了 3 个缺陷；\n- 参加了 2 次评审会。\n\n如需写入下周计划，请替换 `{{下周计划}}`。";
    else answer = "pong";
    for (const ch of splitText(answer, 16)) {
      if (req.signal?.aborted) throw new LlmError("ABORTED", "aborted", { abortedByUser: true });
      if (sc.chunkDelayMs) await delay(sc.chunkDelayMs);
      yield { type: "text", text: ch };
    }
    if (!sc.omitUsage) yield { type: "usage", promptTokens: 412, completionTokens: 128 };
    yield { type: "done", finishReason: "stop" };
    return;
  }
  // 非流式阶段的兜底：作为单段文本
  const res = await mockComplete(_cfg, req);
  yield { type: "text", text: res.text };
  if (res.promptTokens !== null || res.completionTokens !== null)
    yield { type: "usage", promptTokens: res.promptTokens ?? undefined, completionTokens: res.completionTokens ?? undefined };
  yield { type: "done", finishReason: res.finishReason };
}

function splitText(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length ? out : [""];
}

export async function mockListModels(): Promise<ListModelsResult> {
  return { models: ["mock-chat", "mock-pro"], latencyMs: 12 };
}
