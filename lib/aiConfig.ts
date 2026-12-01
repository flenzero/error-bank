// Non-secret AI settings (providers, models, prompts) are committed in
// config/ai.settings.json. API keys are NEVER read from a file: this module is
// bundled into the server Worker, so anything imported here ships in
// dist/server. Keys come only from env (`wrangler secret put` in production,
// `.dev.vars` for local dev).
import settingsFile from "../config/ai.settings.json";

type AIProvider = "deepseek" | "openai";

type AISettingsFile = {
  textProvider?: AIProvider;
  imageProvider?: AIProvider;
  deepseek?: {
    baseUrl?: string;
    model?: string;
  };
  openai?: {
    model?: string;
  };
  gemini?: {
    model?: string;
  };
  prompts?: {
    imageImport?: string | string[];
    explainQuestion?: string | string[];
  };
};

const config = settingsFile as AISettingsFile;

export type RuntimeAIConfig = {
  textProvider: AIProvider;
  imageProvider: AIProvider;
  deepseek: {
    apiKey: string;
    baseUrl: string;
    model: string;
  };
  openai: {
    apiKey: string;
    model: string;
  };
  gemini: {
    apiKey: string;
    model: string;
  };
  prompts: {
    imageImport: string;
    explainQuestion: string;
  };
};

/** Prefer Worker bindings/secrets over process.env (empty stubs must not wipe secrets). */
export function resolveWorkerEnv(
  workerEnv: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return {
    ...(typeof process !== "undefined" ? process.env : {}),
    ...workerEnv,
  };
}

function envText(
  envSource: Record<string, string | undefined>,
  key: string,
  fallback = "",
): string {
  const value = envSource[key];
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function getAIConfig(envSource: Record<string, string | undefined>): RuntimeAIConfig {
  const textProvider = providerFrom(
    envText(envSource, "AI_TEXT_PROVIDER") ||
      envText(envSource, "AI_PROVIDER") ||
      config.textProvider,
    "deepseek",
  );
  const imageProvider = providerFrom(
    envText(envSource, "AI_IMAGE_PROVIDER") || config.imageProvider || textProvider,
    textProvider,
  );

  return {
    textProvider,
    imageProvider,
    deepseek: {
      apiKey: envText(envSource, "DEEPSEEK_API_KEY"),
      baseUrl:
        envText(envSource, "DEEPSEEK_BASE_URL") ||
        config.deepseek?.baseUrl ||
        "https://api.deepseek.com",
      model:
        envText(envSource, "DEEPSEEK_MODEL") ||
        config.deepseek?.model ||
        "deepseek-v4-flash",
    },
    openai: {
      apiKey: envText(envSource, "OPENAI_API_KEY"),
      model: envText(envSource, "OPENAI_MODEL") || config.openai?.model || "gpt-5-mini",
    },
    gemini: {
      apiKey: envText(envSource, "GEMINI_API_KEY"),
      model:
        envText(envSource, "GEMINI_MODEL") || config.gemini?.model || "gemini-3.5-flash",
    },
    prompts: {
      imageImport: promptFrom(config.prompts?.imageImport, defaultImageImportPrompt()),
      explainQuestion: promptFrom(
        config.prompts?.explainQuestion,
        defaultExplainQuestionPrompt(),
      ),
    },
  };
}

function providerFrom(value: unknown, fallback: AIProvider): AIProvider {
  return value === "openai" || value === "deepseek" ? value : fallback;
}

function promptFrom(value: unknown, fallback: string): string {
  if (Array.isArray(value)) {
    const prompt = value.filter((item): item is string => typeof item === "string").join("\n");
    return prompt.trim() || fallback;
  }

  return typeof value === "string" && value.trim() ? value : fallback;
}

function defaultImageImportPrompt(): string {
  return [
    "你是错题库图片导入助手。请从用户上传的一张或多张题目图片中识别所有完整错题，并只输出 JSON，不要输出 Markdown、代码块或解释文字。",
    "输出必须是一个 JSON object，顶层只有 questions 字段。",
    "每道题必须包含 type、category、stem、options、answer、explanation 六个字段。",
    "type 只能取 single、multiple、judge、essay。",
    "single/multiple 的 answer 必须使用 options 里存在的选项 id。",
    "选择题若没有印刷 A/B/C/D，而是 √/×、勾叉图标或 OCR 成 v/x/8 的选项行，按出现顺序映射为 A/B/C/D；答案以参考答案/正确答案为准，忽略我的答案。",
    "judge 的 options 固定为正确/错误，answer 也必须是正确或错误。",
    "essay 的 options 必须是空数组，answer 只放一个参考答案字符串。",
    "如果图片中题目不完整、选项缺失、答案缺失，跳过该题。",
  ].join("\n");
}

function defaultExplainQuestionPrompt(): string {
  return [
    "你是错题库的学习解析助手，负责为一道题生成严谨、完整、容易看懂的解析。",
    "你必须只输出 JSON object，不要输出 Markdown、代码块或额外说明。JSON 顶层只能包含 explanation 和 evidence 两个字段。",
    "你只能基于用户提供的题干、题型、选项、既定答案和已有解析进行推理，不得修改答案，不得臆造题干没有给出的事实。",
    "如果既定答案与题干明显矛盾，请在解析中明确写出“题库答案可能需要复核”，并说明矛盾点；除此之外仍以题库答案为准进行解释。",
    "单选题和多选题：先说明正确答案为什么成立，再逐项说明其他选项为什么不成立；多选题要解释少选、错选的风险点。",
    "判断题：说明判断依据、关键规则，以及题干中容易误判的词。",
    "大题/主观题：给出答题思路、关键要点、可直接记忆的参考表述；如有必要，用一个简短例子帮助理解。",
    "evidence 字段写本次解析的依据来源。优先引用用户提供的题干、选项、既定答案、原解析中的明确表述；如果题干或原解析有法条、教材章节、出处名称，可以写出。",
    "不要编造具体法条编号、教材页码或外部出处；只有题干或已有解析明确给出时才可引用。没有明确外部出处时，evidence 必须说明“未提供可核验的外部出处”。",
    "解析要中文、逻辑顺畅、分层清楚、能让学习者一眼看明白。",
    "输出示例：{\"explanation\":\"答案选 A。首先，……其次，B 项错误在于……因此本题应选 A。\",\"evidence\":\"依据题干、选项、题库既定答案 A 与原解析；未提供可核验的外部出处。\"}",
  ].join("\n");
}
