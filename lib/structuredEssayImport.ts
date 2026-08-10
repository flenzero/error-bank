import type { NewQuestionInput } from "./types";
import { cleanupImportText } from "./importTextBatches";

type TopLevelQuestionMatch = {
  start: number;
  title: string;
  categoryHint: string;
};

type ParsedEssayBlock = {
  stem: string;
  answer: string;
  explanation: string;
};

const TOP_LEVEL_QUESTION_RE =
  /^\s*(第\s*[\d０-９一二三四五六七八九十百千万]+\s*[题題]\s*(?:[（(]\s*([^）)\n]{1,30})\s*[）)])?)/gm;
const SUB_QUESTION_RE =
  /^\s*((?:\d{1,3}|[０-９]{1,3})\s*[-－—]\s*(?:\d{1,3}|[０-９]{1,3})\s*[.．、)]?)\s*/gm;
const ANSWER_MARKER_RE = /(?:【\s*(?:参考答案|答案)\s*】|(?:参考答案|答案)\s*[:：])/;
const EXPLANATION_MARKER_RE = /(?:【\s*(?:参考解析|解析)\s*】|(?:参考解析|解析)\s*[:：])/;
const ESSAY_CATEGORY_RE = /简答|案例|综合|计算|分析|论述|问答|主观|大题/;

export function recognizeStructuredEssayQuestions(text: string): NewQuestionInput[] {
  const cleanText = stripImportEnvelope(text);
  const matches = findTopLevelQuestionMatches(cleanText);
  if (matches.length === 0) return [];

  const questions: NewQuestionInput[] = [];

  for (const [index, match] of matches.entries()) {
    const nextMatch = matches[index + 1];
    const block = cleanText.slice(match.start, nextMatch?.start ?? cleanText.length);
    const category = detectEssayCategory(match, cleanText.slice(0, match.start));
    if (!category) return [];

    const parsed = parseEssayBlock(block);
    if (!parsed) return [];

    questions.push({
      type: "essay",
      category,
      stem: parsed.stem,
      options: [],
      answer: [parsed.answer].filter(Boolean),
      explanation: parsed.explanation,
      source: "ai",
    });
  }

  return questions;
}

function stripImportEnvelope(text: string): string {
  return cleanupImportText(text)
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      return (
        !/^【导入批次\s*\d+\s*\/\s*\d+】$/.test(trimmed) &&
        !/^本批已尽量按题目边界切分/.test(trimmed) &&
        !/^【(?:文档|文本|图片)\s+\d+[-\d]*[：:]/.test(trimmed)
      );
    })
    .join("\n")
    .trim();
}

function findTopLevelQuestionMatches(text: string): TopLevelQuestionMatch[] {
  return Array.from(text.matchAll(TOP_LEVEL_QUESTION_RE), (match) => ({
    start: match.index,
    title: match[1].trim(),
    categoryHint: (match[2] ?? "").trim(),
  }));
}

function detectEssayCategory(
  match: TopLevelQuestionMatch,
  precedingText: string,
): string | null {
  const source =
    match.categoryHint ||
    precedingText
      .split("\n")
      .slice(-6)
      .reverse()
      .find((line) => ESSAY_CATEGORY_RE.test(line)) ||
    "";

  if (!ESSAY_CATEGORY_RE.test(source)) return null;
  if (/简答/.test(source)) return "简答题";
  if (/案例|分析/.test(source)) return "案例分析题";
  if (/计算/.test(source)) return "计算分析题";
  if (/综合/.test(source)) return "综合题";
  if (/论述/.test(source)) return "论述题";
  return "大题";
}

function parseEssayBlock(block: string): ParsedEssayBlock | null {
  const subQuestionStarts = findSubQuestionStarts(block);
  if (subQuestionStarts.length === 0) return parseSingleAnswerEssayBlock(block);

  const intro = block.slice(0, subQuestionStarts[0]).trim();
  const promptParts: string[] = [];
  const answerParts: string[] = [];
  const explanationParts: string[] = [];

  for (const [index, start] of subQuestionStarts.entries()) {
    const end = subQuestionStarts[index + 1] ?? block.length;
    const segment = block.slice(start, end).trim();
    const answerMatch = ANSWER_MARKER_RE.exec(segment);
    if (!answerMatch) return null;

    const prompt = cleanupImportText(segment.slice(0, answerMatch.index));
    const answerBody = segment.slice(answerMatch.index + answerMatch[0].length);
    const { mainText: answer, explanation } = splitExplanation(answerBody);
    if (!prompt || !answer) return null;

    const label = extractSubQuestionLabel(prompt) ?? `${index + 1}.`;
    promptParts.push(prompt);
    answerParts.push(`${label} ${answer}`);
    if (explanation) explanationParts.push(`${label} ${explanation}`);
  }

  const stem = cleanupImportText([intro, ...promptParts].filter(Boolean).join("\n"));
  const answer = cleanupImportText(answerParts.join("\n\n"));
  if (!stem || !answer) return null;

  return {
    stem,
    answer,
    explanation: cleanupImportText(explanationParts.join("\n\n")),
  };
}

function parseSingleAnswerEssayBlock(block: string): ParsedEssayBlock | null {
  const answerMatch = ANSWER_MARKER_RE.exec(block);
  if (!answerMatch) return null;

  const stem = cleanupImportText(block.slice(0, answerMatch.index));
  const { mainText: answer, explanation } = splitExplanation(
    block.slice(answerMatch.index + answerMatch[0].length),
  );
  if (!stem || !answer) return null;

  return { stem, answer, explanation };
}

function findSubQuestionStarts(block: string): number[] {
  return Array.from(block.matchAll(SUB_QUESTION_RE), (match) => match.index);
}

function splitExplanation(text: string): { mainText: string; explanation: string } {
  const explanationMatch = EXPLANATION_MARKER_RE.exec(text);
  if (!explanationMatch) {
    return {
      mainText: cleanupImportText(text),
      explanation: "",
    };
  }

  return {
    mainText: cleanupImportText(text.slice(0, explanationMatch.index)),
    explanation: cleanupImportText(text.slice(explanationMatch.index + explanationMatch[0].length)),
  };
}

function extractSubQuestionLabel(prompt: string): string | null {
  const firstLine = prompt.split("\n")[0]?.trim() ?? "";
  const match = /^((?:\d{1,3}|[０-９]{1,3})\s*[-－—]\s*(?:\d{1,3}|[０-９]{1,3})\s*[.．、)]?)/.exec(
    firstLine,
  );
  return match?.[1].replace(/\s+/g, "") ?? null;
}
