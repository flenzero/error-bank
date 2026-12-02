import { env } from "cloudflare:workers";
import type { NewQuestionInput } from "./types";
import { normalizeQuestionInput } from "./db";
import { getAIConfig, resolveWorkerEnv } from "./aiConfig";
import { buildImportGuidanceText, type ImportGuidance } from "./importGuidance";
import { normalizeOcrImportText } from "./ocrImportNormalize";
import { recognizeStructuredEssayQuestions } from "./structuredEssayImport";

type ImportedQuestionsPayload = {
  questions: Array<{
    type: "single" | "multiple" | "judge" | "essay";
    category: string;
    stem: string;
    options: Array<{ id: string; text: string }>;
    answer: string[];
    explanation: string;
  }>;
};

type DeepSeekChatResponse = {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
  };
};

type TextImportContext = ImportGuidance & {
  memory?: string;
};

const IMPORT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["questions"],
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["type", "category", "stem", "options", "answer", "explanation"],
        properties: {
          type: {
            type: "string",
            enum: ["single", "multiple", "judge", "essay"],
          },
          category: {
            type: "string",
            description: "学科内的知识点分类。无法判断时填“未分类”。",
          },
          stem: {
            type: "string",
            description: "完整题干。不要包含答案或解析。题干里的表格用 Markdown 表格保留，行与行之间用换行符分隔。",
          },
          options: {
            type: "array",
            description: "选择题必须拆分选项，id 只填 A/B/C/D/E/F/G/H，不要带句点、括号或顿号；text 不要重复写选项编号。",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["id", "text"],
              properties: {
                id: { type: "string" },
                text: { type: "string" },
              },
            },
          },
          answer: {
            type: "array",
            items: { type: "string" },
            description: "客观题填选项 id 或“正确/错误”。多选题必须拆成多个元素，例如 [\"A\",\"C\"]，不要写成 \"AC\" 或 \"A、C\"。大题填参考答案正文作为唯一元素。",
          },
          explanation: {
            type: "string",
            description: "解析。图片没有解析时填空字符串。",
          },
        },
      },
    },
  },
} as const;

const TEXT_IMPORT_MAX_TOKENS = 12000;

/**
 * The app pairs each sub-question with its answer by the label that starts a
 * line in both stem and answer (lib/essay.ts parseEssayQuestion).
 */
const ESSAY_PARTS_RULE = [
  "大题小问格式（界面靠行首编号把每个小问和它的答案对应起来）：",
  "stem 先写共同的案情/背景；每个小问单独起一行，行首写（1）（2）…，后面接这一问的资料或要求。",
  "answer[0] 按同样的编号分段：每段单独起一行，行首写和题干完全相同的编号（题干用（1）答案也用（1）），段与段之间空一行；不要把几问的答案写成一段。",
  "由“补充例题”“接上例”“续上题”等多段资料拼成的一道大题：共同背景放在题干开头；每一段新资料（连同它自己的已知条件）作为一个小问，按出现顺序编号。原文没有写“要求”时，在这一问的资料后面加一行“要求（根据答案整理）：…”，只按这一问答案的内容概括要做什么，不要编造数字。",
  "题干里已知条件、资料原有的（1）（2）编号不要放在行首，改写成①②…，行首的（1）（2）只留给小问。原题只有一问时不要硬拆。",
].join("\n");

/** The app shows answers as stored, so line breaks and notes must survive. */
const ANSWER_TEXT_RULE = [
  "参考答案和解析照原文抄写，不要改写、概括或删减：",
  "保留原有换行：每笔分录的借方、贷方科目，每个计算步骤各占一行；不要把多行合成一段，也不要用分号、句号把几行连起来。",
  "金额、算式后面的括号说明（如“（给定）”“（倒挤）”“（购买日）”）照原文保留。不要补写原文没有的计算结果、结论，也不要加“相关分录如下”之类的引导语；原文在哪里结束就在哪里结束。",
].join("\n");

const TABLE_IMPORT_RULE = [
  "表格规则：题干、选项、参考答案或解析里如果有表格，必须用 Markdown 表格完整保留在对应字段中（通常放在 stem 的题目描述之后）：",
  "第一行表头，第二行 | --- | --- |，每行一条、行与行之间用换行符分隔，单元格内容一字不改，单元格内换行写成 <br>。",
  "输入里已有的 Markdown 表格（以 | 开头的连续行）要原样复制；图片里的表格要逐格转写。不要把表格改写成句子，不要把表格行当作选项，也不要为了“合并成一个字符串”而把表格压成一行。",
  "表头、列数和单元格内容都不改：不要新增或改名列（例如把空表头改成“备注”），不要把几个表格合并成一个，也不要在表格外把表格里的内容再写一遍。",
].join("\n");

export async function recognizeQuestionsFromImages(
  files: File[],
  guidance: ImportGuidance = {},
): Promise<NewQuestionInput[]> {
  const aiConfig = getAIConfig(resolveWorkerEnv(env as Record<string, string | undefined>));

  if (aiConfig.imageProvider === "deepseek") {
    throw new Error(
      "DeepSeek 图片导入应走 OCR 自动导入流程，请刷新页面后重试。",
    );
  }

  if (!aiConfig.openai.apiKey) {
    throw new Error("未配置 OPENAI_API_KEY，暂时无法使用图片识别。");
  }

  const imageParts = await Promise.all(
    files.map(async (file) => ({
      type: "input_image",
      image_url: `data:${file.type || "image/png"};base64,${await fileToBase64(file)}`,
      detail: "high",
    })),
  );
  const guidanceText = buildImportGuidanceText(guidance);

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${aiConfig.openai.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: aiConfig.openai.model,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: aiConfig.prompts.imageImport,
            },
            { type: "input_text", text: ESSAY_PARTS_RULE },
            { type: "input_text", text: ANSWER_TEXT_RULE },
            { type: "input_text", text: TABLE_IMPORT_RULE },
            ...(guidanceText
              ? [{ type: "input_text", text: guidanceText }]
              : []),
            ...imageParts,
          ],
        },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "wrong_question_import",
          strict: true,
          schema: IMPORT_SCHEMA,
        },
      },
    }),
  });

  const payload = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    const message = extractOpenAIError(payload) ?? `AI 识别失败：${response.status}`;
    throw new Error(message);
  }

  const outputText = extractOutputText(payload);
  if (!outputText) {
    throw new Error("AI 没有返回可解析的题目。");
  }

  return normalizeImportedQuestions(parseImportedQuestionsPayload(outputText));
}

export async function recognizeQuestionsFromText(
  rawText: string,
  context: TextImportContext = {},
): Promise<NewQuestionInput[]> {
  const text = normalizeOcrImportText(rawText);
  if (text.length < 10) {
    throw new Error("请粘贴 OCR 后的题目文字。");
  }

  const structuredEssayQuestions = recognizeStructuredEssayQuestions(text);
  const guidanceText = buildImportGuidanceText(context);
  if (structuredEssayQuestions.length > 0 && !guidanceText) {
    return structuredEssayQuestions.map((question) => normalizeQuestionInput(question));
  }

  const aiConfig = getAIConfig(resolveWorkerEnv(env as Record<string, string | undefined>));

  if (aiConfig.textProvider !== "deepseek") {
    throw new Error("当前文字导入只接入了 DeepSeek，请把 textProvider 配置为 deepseek。");
  }

  if (!aiConfig.deepseek.apiKey) {
    throw new Error("未配置 DeepSeek Key。线上请用 Cloudflare Secret 配置 DEEPSEEK_API_KEY。");
  }

  const memory = cleanupTextImportContext(context.memory ?? "");
  const userContent = [
    guidanceText,
    memory
      ? [
          "【上一小批记忆】",
          "下面内容只用于理解连续导入的上下文、题型、知识点和跨段残缺题。不要把只存在于记忆中的完整旧题再次输出。",
          memory,
        ].join("\n")
      : "",
    "【当前小批正文】",
    "只抽取当前小批正文中的完整题目；如当前小批开头延续上一小批未完题，可结合上一小批记忆补全后输出。",
    text,
  ]
    .filter(Boolean)
    .join("\n\n");

  const response = await fetch(
    `${aiConfig.deepseek.baseUrl.replace(/\/$/, "")}/chat/completions`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aiConfig.deepseek.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: aiConfig.deepseek.model,
        messages: [
          {
            role: "system",
            content: [
              aiConfig.prompts.imageImport,
              "当前输入不是图片，而是 OCR、文档或手动整理后的错题文字小批片段。请按同样 JSON 结构抽取题目。",
              "导入内容可能带有【导入批次】、【文档】、【图片】等分隔标记，这些标记只用于定位来源，不要写入题干。",
              "这是批量导入流程。你必须逐行扫描本批文本，尽可能穷尽抽取本批中所有完整题目；不要摘要，不要只返回前几题，不要因为内容较长而省略后半段。",
              "本批通常已经按题目边界切小，每批约 1 到 6 道题；返回的 questions 数量应尽量接近本批可判断的完整题目数量。",
              "如果用户提供了【上一小批记忆】，它只是连续导入上下文：可用于继承题型、知识点、章节标题，或补全当前小批开头被切开的题目。",
              "严禁把只存在于【上一小批记忆】里的完整旧题再次输出；只有当当前小批正文包含该题的后续内容、答案或解析时，才可结合记忆补全这一道跨段题。",
              "如果看到单选题、多选题、判断题、大题、案例题、计算题等章节标题，应把它作为后续题目的题型线索，直到新的题型标题出现。",
              "案例题、简答题、综合题、计算分析题等大题：同一案情只输出一道 essay。题干放完整案情；同一案情下的（1）（2）、1-1、1-2、（1-4）等小问都保留在这道题的 stem 中，answer[0] 汇总各小问参考答案。不要把“续上题案情”拆成独立题；如果后文只是同一案情的新小问，并入前面那道大题。",
              "选择题选项可能是 A/B/C/D 分行，也可能挤在同一行；请尽量拆成 options。判断题统一使用“正确/错误”两个选项。",
              "题库 App 截图常见：选项没有印刷 A/B/C/D，而是用 √/✓/✔、×/✕/✗，或 OCR 误识别成的 v/V/x/8 等符号开头；请按从上到下顺序依次映射为 A、B、C、D…，options.text 只保留选项正文。",
              "若 OCR 把选项正文识别残缺、漏行或乱码，但解析出现“首先是…其次是…最后是…”或“选项X不当选”，请据此重建 options：正确项按字母顺序对应这些短语；解析未给出正文的干扰项可填“（OCR未识别）”，不要丢掉该字母。",
              "若文本里已有预处理生成的 A./B./C./D. 选项行，直接采用；仍无法得到至少 2 个有效选项时才跳过。",
              "选择题的 options.id 必须只使用 A/B/C/D/E/F/G/H，不能带句点、括号、顿号或其他文字；options.text 只放选项正文，不要重复 A. 或（A）。",
              "选择题的 answer 必须是数组。单选题例如 [\"A\"]；多选题必须拆成 [\"A\",\"C\"]，不要写成 [\"AC\"]、[\"A、C\"] 或 [\"答案：A、C\"]。",
              "答案优先取“参考答案”“正确答案”“答案”；若同时出现“我的答案”，一律忽略“我的答案”，不要把用户错选写入 answer。",
              "答案、解析、知识点可能在题目后方，也可能写成“答案：”“正确答案：”“参考答案：”“解析：”。题干不要包含答案或解析。",
              "只跳过缺少题干、缺少选择题选项、缺少客观题答案等无法入库的题目；不要跳过已经具备题干、选项和答案的完整题。",
              "不要猜缺失答案。不要合并相邻题目。不要把同一道题重复输出。",
              ESSAY_PARTS_RULE,
              ANSWER_TEXT_RULE,
              TABLE_IMPORT_RULE,
            ].join("\n"),
          },
          {
            role: "user",
            content: userContent,
          },
        ],
        response_format: { type: "json_object" },
        temperature: 0.1,
        max_tokens: TEXT_IMPORT_MAX_TOKENS,
      }),
    },
  );

  const payload = (await response.json()) as DeepSeekChatResponse;
  if (!response.ok) {
    throw new Error(payload.error?.message ?? `AI 文字导入失败：${response.status}`);
  }

  const content = payload.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("AI 没有返回可解析的题目。");
  }

  return normalizeImportedQuestions(parseImportedQuestionsPayload(content));
}

function cleanupTextImportContext(value: string): string {
  return value
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 3200);
}

function parseImportedQuestionsPayload(content: string): ImportedQuestionsPayload {
  try {
    return JSON.parse(content) as ImportedQuestionsPayload;
  } catch {
    const start = content.indexOf("{");
    const end = content.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(content.slice(start, end + 1)) as ImportedQuestionsPayload;
      } catch {
        throw new Error("AI 返回的导入格式不正确，请稍后重试。");
      }
    }
    throw new Error("AI 返回的导入格式不正确，请稍后重试。");
  }
}

function normalizeImportedQuestions(parsed: ImportedQuestionsPayload): NewQuestionInput[] {
  const rawQuestions: unknown[] = Array.isArray(parsed?.questions) ? parsed.questions : [];
  // Keep "DeepSeek" out of these messages: the client reads that word as a
  // configuration error and stops importing the remaining batches.
  if (rawQuestions.length === 0) {
    throw new Error(
      "AI 没在这段文字里找到完整的题目（常见原因：截图只拍到答案或解析，没拍到题干和要求）。请把题干那张截图一起导入，或检查下方识别文字是否完整。",
    );
  }

  const questions: NewQuestionInput[] = [];
  const rejected = new Set<string>();
  for (const question of rawQuestions) {
    try {
      questions.push(
        normalizeQuestionInput({
          ...(question as NewQuestionInput),
          source: "ai",
        }),
      );
    } catch (error) {
      // Badly structured AI rows should not poison the whole batch.
      rejected.add(error instanceof Error ? error.message : "格式不正确");
    }
  }

  if (questions.length === 0) {
    throw new Error(
      `AI 返回了 ${rawQuestions.length} 道题，但都缺少入库必需的内容（${[...rejected].slice(0, 3).join("；")}）。`,
    );
  }

  return questions;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function extractOutputText(payload: Record<string, unknown>): string | null {
  if (typeof payload.output_text === "string") return payload.output_text;

  const output = payload.output;
  if (!Array.isArray(output)) return null;

  for (const item of output) {
    if (!item || typeof item !== "object" || !("content" in item)) continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;

    for (const part of content) {
      if (
        part &&
        typeof part === "object" &&
        "text" in part &&
        typeof (part as { text?: unknown }).text === "string"
      ) {
        return (part as { text: string }).text;
      }
    }
  }

  return null;
}

function extractOpenAIError(payload: Record<string, unknown>): string | null {
  const error = payload.error;
  if (!error || typeof error !== "object") return null;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : null;
}
