import { env } from "cloudflare:workers";
import { getAIConfig } from "./aiConfig";
import { QUESTION_TYPE_LABEL, type Question } from "./types";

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

type ExplanationPayload = {
  explanation?: unknown;
  evidence?: unknown;
};

export type GeneratedExplanation = {
  explanation: string;
  evidence: string;
};

export async function generateAIExplanation(question: Question): Promise<GeneratedExplanation> {
  const aiConfig = getAIConfig({
    ...(env as Record<string, string | undefined>),
    ...process.env,
  });

  if (aiConfig.textProvider !== "deepseek") {
    throw new Error("当前 AI 解析只接入了 DeepSeek，请把 textProvider 配置为 deepseek。");
  }

  if (!aiConfig.deepseek.apiKey) {
    throw new Error("未配置 DeepSeek Key。线上请用 Cloudflare Secret 配置 DEEPSEEK_API_KEY。");
  }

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
            content: aiConfig.prompts.explainQuestion,
          },
          {
            role: "user",
            content: [
              "请为下面这道错题生成 JSON 解析，必须包含 JSON 字段 explanation 和 evidence。",
              "题目信息：",
              JSON.stringify(toQuestionPayload(question), null, 2),
            ].join("\n"),
          },
        ],
        response_format: { type: "json_object" },
        temperature: 0.2,
        max_tokens: 1800,
      }),
    },
  );

  const payload = (await response.json()) as DeepSeekChatResponse;
  if (!response.ok) {
    throw new Error(payload.error?.message ?? `AI 解析失败：${response.status}`);
  }

  const content = payload.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("AI 没有返回解析内容。");
  }

  const parsed = parseExplanation(content);
  if (!parsed) {
    throw new Error("AI 返回的解析格式不正确，请稍后重试。");
  }

  return parsed;
}

function toQuestionPayload(question: Question) {
  return {
    type: question.type,
    typeLabel: QUESTION_TYPE_LABEL[question.type],
    category: question.category || "未分类",
    stem: question.stem,
    options: question.options,
    answer: question.answer,
    existingExplanation: question.explanation || "",
    existingNote: question.note || "",
    existingAIExplanation: question.aiExplanation || "",
    existingAIEvidence: question.aiEvidence || "",
  };
}

function parseExplanation(content: string): GeneratedExplanation | null {
  try {
    const parsed = JSON.parse(content) as ExplanationPayload;
    if (typeof parsed.explanation !== "string") return null;
    const explanation = parsed.explanation.trim();
    if (explanation.length < 12) return null;

    const evidence =
      typeof parsed.evidence === "string" && parsed.evidence.trim()
        ? parsed.evidence.trim()
        : "依据题干、选项、题库既定答案与原解析进行推理；未提供可核验的外部出处。";

    return { explanation, evidence };
  } catch {
    return null;
  }
}
