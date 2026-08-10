import {
  isQuestionType,
  type NewQuestionInput,
  type OptionItem,
  type QuestionType,
} from "./types";

export type NormalizedQuestionInput = {
  type: QuestionType;
  category: string;
  stem: string;
  options: OptionItem[];
  answer: string[];
  explanation: string;
  note: string;
  source: "manual" | "ai";
};

const CHOICE_ID_RE = /[A-H]/;
const INLINE_OPTION_MARKER_RE =
  /(^|[\n\r\t ]+)(?:(?:\(\s*([A-Ha-h])\s*\))|([A-Ha-h])[.．、:：)）])\s*/g;

export function normalizeQuestionInput(input: NewQuestionInput): NormalizedQuestionInput {
  const type = isQuestionType(input.type) ? input.type : inferQuestionType(input);
  const category = (input.category ?? "").trim() || "未分类";
  const originalStem = input.stem.trim();
  const inlineChoice = isChoiceType(type) ? extractInlineChoiceOptions(originalStem) : null;
  const stem = inlineChoice?.stem ?? originalStem;
  if (!stem) throw new Error("题干不能为空。");

  const inputOptions = input.options ?? [];
  const options = normalizeOptions(
    type,
    inputOptions.length >= 2 ? inputOptions : inlineChoice?.options ?? inputOptions,
  );
  const answer = normalizeAnswers(type, input.answer ?? []);

  if ((type === "single" || type === "multiple") && options.length < 2) {
    throw new Error("选择题至少需要 2 个选项。");
  }

  if (type !== "essay" && answer.length === 0) {
    throw new Error("客观题需要填写答案。");
  }

  if (type === "single" && answer.length > 1) {
    throw new Error("单选题只能有 1 个答案。");
  }

  if (type !== "essay") {
    const validIds = new Set(options.map((option) => option.id));
    const invalidAnswer = answer.find((item) => !validIds.has(item));
    if (invalidAnswer) {
      throw new Error(`答案 ${invalidAnswer} 不在选项中。`);
    }
  }

  return {
    type,
    category,
    stem,
    options,
    answer,
    explanation: (input.explanation ?? "").trim(),
    note: (input.note ?? "").trim(),
    source: input.source ?? "manual",
  };
}

function inferQuestionType(input: NewQuestionInput): QuestionType {
  const answers = input.answer ?? [];
  if ((input.options ?? []).length > 0) {
    return normalizeAnswers("multiple", answers).length > 1 ? "multiple" : "single";
  }
  return "single";
}

function isChoiceType(type: QuestionType): boolean {
  return type === "single" || type === "multiple";
}

function normalizeOptions(type: QuestionType, options: OptionItem[]): OptionItem[] {
  if (type === "judge") {
    return [
      { id: "正确", text: "正确" },
      { id: "错误", text: "错误" },
    ];
  }

  if (type === "essay") return [];

  const normalized = options
    .map((option, index) => {
      const id = normalizeChoiceId(option.id) ?? String.fromCharCode(65 + index);
      const text = stripOptionPrefix(option.text, id).trim();
      return { id, text };
    })
    .filter((option) => option.text);

  return Array.from(new Map(normalized.map((option) => [option.id, option])).values());
}

function extractInlineChoiceOptions(stem: string): { stem: string; options: OptionItem[] } | null {
  const normalized = stem.normalize("NFKC");
  const markers = Array.from(normalized.matchAll(INLINE_OPTION_MARKER_RE), (match) => ({
    id: (match[2] ?? match[3] ?? "").toUpperCase(),
    markerStart: match.index + match[1].length,
    contentStart: match.index + match[0].length,
  })).filter((marker) => marker.id);

  if (markers.length < 2) return null;

  const options = markers
    .map((marker, index) => {
      const nextMarker = markers[index + 1];
      const text = trimInlineOptionTail(
        stem.slice(marker.contentStart, nextMarker?.markerStart ?? stem.length),
      );
      return { id: marker.id, text };
    })
    .filter((option) => option.text);

  if (options.length < 2) return null;

  const stemText = stem.slice(0, markers[0].markerStart).trim();
  return {
    stem: stemText || stem.trim(),
    options,
  };
}

function trimInlineOptionTail(value: string): string {
  return value.replace(/\s*(?:正确答案|参考答案|答案|解析)[:：].*$/s, "").trim();
}

function normalizeAnswers(type: QuestionType, answers: string[]): string[] {
  if (type === "essay") {
    return answers.map((item) => item.normalize("NFKC").trim()).filter(Boolean);
  }

  if (type === "judge") {
    return Array.from(
      new Set(
        answers
          .flatMap(splitAnswerText)
          .map(normalizeJudgeAnswer)
          .filter((item): item is string => Boolean(item)),
      ),
    );
  }

  return Array.from(
    new Set(
      answers
        .flatMap(splitAnswerText)
        .flatMap((item) => extractChoiceAnswers(item))
        .filter(Boolean),
    ),
  );
}

function normalizeChoiceId(value: string): string | null {
  const clean = value.normalize("NFKC").trim().toUpperCase();
  const match = CHOICE_ID_RE.exec(clean);
  return match?.[0] ?? null;
}

function splitAnswerText(value: string): string[] {
  const clean = value
    .normalize("NFKC")
    .replace(/正确答案|参考答案|答案|选项|选择|应选|为|[:：]/g, " ")
    .trim();
  if (!clean) return [];
  return clean.split(/[\s,，、;；/|]+|和|及|与|或/).filter(Boolean);
}

function extractChoiceAnswers(value: string): string[] {
  const clean = value.normalize("NFKC").trim().toUpperCase();
  if (!clean) return [];

  const compact = clean.replace(/[^A-H]/g, "");
  if (compact.length > 0 && compact.length <= 8) {
    return compact.split("");
  }

  return Array.from(clean.matchAll(/[A-H]/g), (match) => match[0]);
}

function normalizeJudgeAnswer(value: string): string | null {
  const clean = value
    .normalize("NFKC")
    .trim()
    .toUpperCase()
    .replace(/^(答案|正确答案|参考答案|应选|选择|选项)[为是:：\s]*/, "")
    .replace(/^[为:：\s]+/, "");

  if (
    clean === "B" ||
    clean === "错" ||
    clean === "错误" ||
    clean === "否" ||
    clean === "×" ||
    /不是|不对|不正确/.test(clean)
  ) {
    return "错误";
  }

  if (
    clean === "A" ||
    clean === "对" ||
    clean === "正确" ||
    clean === "是" ||
    clean === "√"
  ) {
    return "正确";
  }

  return null;
}

function stripOptionPrefix(text: string, id: string): string {
  const clean = text.normalize("NFKC").trim();
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return clean
    .replace(new RegExp(`^[(（]\\s*${escapedId}\\s*[)）]\\s*`, "i"), "")
    .replace(new RegExp(`^${escapedId}[)）][.．、:：\\s]*`, "i"), "")
    .replace(new RegExp(`^${escapedId}[.．、:：\\s]+`, "i"), "");
}
