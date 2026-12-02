import { cleanupImportText } from "./importTextBatches";
import { convertTabSeparatedTables, protectTables, restoreTables } from "./markdownTable";

const CHECK_MARK_PREFIX_RE = /^[√✓✔☑ⅤⅴvVyYＶ]\s*[)）．．、:：|｜]?\s*/u;
const CROSS_MARK_PREFIX_RE = /^[×✕✗✘ｘxXＸ]\s*[)）．．、:：|｜]?\s*/u;
const BOX_AS_DIGIT_PREFIX_RE = /^[80Oo○●■□▪▫]\s+(?=[\u4e00-\u9fff])/u;
const MARK_OPTION_PREFIX_RE =
  /^(?:[√✓✔☑ⅤⅴvVyYＶ×✕✗✘ｘxXＸ]\s*[)）．．、:：|｜]?|[80Oo○●■□▪▫]\s+)(?=[\u4e00-\u9fff])/u;
const SECTION_HEADER_RE =
  /^(?:参考答案|我的答案|正确答案|答案解析|答案|解析|知识点)(?:\s|[:：]|$)/u;
const OCR_NOISE_LINE_RE =
  /^(?:[√✓✔☑ⅤⅴvVyYＶ×✕✗✘ｘxXＸ]\s*)?(?:[A-Za-z]{1,6}|[Eｅ]{2,8}|[0-9]{1,3})$/u;
const LETTERED_OPTION_LINE_RE = /^\s*([A-H])[.．、:：)）]\s*(.+?)\s*$/u;
const SHORT_OPTION_CANDIDATE_RE =
  /^(?:[√✓✔☑ⅤⅴvVyYＶ×✕✗✘ｘxXＸ80Oo○●■□▪▫]\s*[)）．．、:：|｜]?\s*)?([\u4e00-\u9fff·]{2,16})$/u;

/**
 * Normalize OCR / pasted import text before AI extraction.
 * Focuses on quiz-app screenshots where √/× UI options OCR poorly.
 */
export function normalizeOcrImportText(text: string): string {
  let normalized = normalizeKeepingCircledNumbers(cleanupImportText(text));
  normalized = convertTabSeparatedTables(normalized);
  // Tables are set aside so the line-based quiz-screenshot rules below
  // cannot drop numeric cells, separator rows or short rows.
  const protectedText = protectTables(normalized);
  normalized = protectedText.text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "");
  normalized = stripQuizAppChrome(normalized);
  normalized = splitGluedAnswerMarkers(normalized);
  normalized = preferReferenceAnswer(normalized);
  normalized = rewriteCheckmarkOptionBlocks(normalized);
  normalized = dropOcrNoiseLines(normalized);
  normalized = reconstructOptionsFromExplanation(normalized);
  return cleanupImportText(restoreTables(normalized, protectedText.tables));
}

/**
 * NFKC (full-width punctuation and digits to half-width), except circled
 * numbers: NFKC turns "①" into "1", so "A. ①②" would read "A. 12" and
 * "①将子公司…" would lose its marker.
 */
function normalizeKeepingCircledNumbers(text: string): string {
  return text
    .split(/([\u2460-\u2473\u3251-\u325f\u32b1-\u32bf])/u)
    .map((part, index) => (index % 2 === 1 ? part : part.normalize("NFKC")))
    .join("");
}

const APP_CHROME_WORD_RE = /内标记|标记|设置|收藏|纠错|分享/gu;

/** "标记", "设置", "内标记 | 人@ 设置": toolbar rows, not question text such as "设置费". */
function isToolbarLine(trimmed: string): boolean {
  const words = new Set(trimmed.match(APP_CHROME_WORD_RE) ?? []);
  if (words.size === 0 || trimmed.length > 24) return false;
  if (words.size >= 2) return true;
  const rest = trimmed
    .replace(APP_CHROME_WORD_RE, "")
    .replace(/[\s\p{P}\p{S}\d]/gu, "");
  return rest.length === 0;
}

function stripQuizAppChrome(text: string): string {
  return text
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      if (/^\d{1,2}:\d{2}\b/.test(trimmed) && /(?:Hel|5G|4G|Wi-?Fi|\d{1,3}\s*%?)$/i.test(trimmed)) {
        return false;
      }
      if (/斯尔|免费题库|题库\s*$/u.test(trimmed) && trimmed.length <= 20) return false;
      if (
        /(?:标记|设置)/.test(trimmed) &&
        /(?:选择题|判断题|题库|内标记)/.test(trimmed) &&
        trimmed.length <= 40
      ) {
        return false;
      }
      if (isToolbarLine(trimmed)) return false;
      if (/^OO+$/i.test(trimmed)) return false;
      if (/^AI老师$/u.test(trimmed)) return false;
      if (/^\d{1,2}\/\d{1,2}$/.test(trimmed)) return false;
      return true;
    })
    .join("\n");
}

function splitGluedAnswerMarkers(text: string): string {
  return text
    .replace(/(参考答案\s*[:：]?\s*[A-Ha-h]{1,8})\s*(答案解析|解析)/gu, "$1\n$2")
    .replace(/(正确答案\s*[:：]?\s*[A-Ha-h]{1,8})\s*(答案解析|解析)/gu, "$1\n$2")
    .replace(/(答案\s*[:：]?\s*[A-Ha-h]{1,8})\s*(答案解析|解析)/gu, "$1\n$2");
}

function preferReferenceAnswer(text: string): string {
  let result = text;

  result = result.replace(
    /参考答案\s*[|｜]?\s*我的答案\s*\n+\s*([A-Ha-h](?:\s*[、,，]?\s*[A-Ha-h]){0,7})\s*[|｜]\s*[A-Ha-h、,，\s]+/gu,
    "参考答案：$1",
  );

  result = result.replace(
    /参考答案\s*[:：]?\s*([A-Ha-h](?:\s*[、,，]?\s*[A-Ha-h]){0,7})\s*[|｜]?\s*我的答案\s*[:：]?\s*[A-Ha-h、,，\s]+/gu,
    "参考答案：$1",
  );

  result = result.replace(/^\s*我的答案\s*[:：]?\s*[A-Ha-h、,，\s]*$/gimu, "");
  return result;
}

function rewriteCheckmarkOptionBlocks(text: string): string {
  const lines = text.split("\n");
  const output: string[] = [];
  let index = 0;

  while (index < lines.length) {
    if (!isMarkOptionLine(lines[index])) {
      output.push(lines[index]);
      index += 1;
      continue;
    }

    const blockStart = index;
    const optionLines: string[] = [];
    while (index < lines.length && isMarkOptionLine(lines[index])) {
      optionLines.push(stripMarkOptionPrefix(lines[index]));
      index += 1;
    }

    if (optionLines.length >= 2 && optionLines.length <= 8) {
      for (const [optionIndex, optionText] of optionLines.entries()) {
        output.push(`${String.fromCharCode(65 + optionIndex)}. ${optionText}`);
      }
      continue;
    }

    for (let restore = blockStart; restore < index; restore += 1) {
      output.push(lines[restore]);
    }
  }

  return output.join("\n");
}

const BARE_ANSWER_HEADER_RE = /^(?:参考答案|正确答案|答案)\s*[:：]?$/u;

function dropOcrNoiseLines(text: string): string {
  let previous = "";
  return text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (/^[|｜]\s*解析/.test(trimmed)) return "解析";
      return line;
    })
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      const afterAnswerHeader = BARE_ANSWER_HEADER_RE.test(previous);
      previous = trimmed;
      if (SECTION_HEADER_RE.test(trimmed)) return true;
      if (LETTERED_OPTION_LINE_RE.test(trimmed)) return true;
      // "参考答案\nABD" or "答案\n125": the short line is the answer, not noise.
      if (afterAnswerHeader) return true;
      if (OCR_NOISE_LINE_RE.test(trimmed)) return false;
      if (/^[|｜\/\\·•=~-]{1,6}$/.test(trimmed)) return false;
      return true;
    })
    .join("\n");
}

/**
 * When option rows are missing/garbled but 解析 lists option phrases,
 * rebuild A/B/C/D lines so DeepSeek still has usable options.
 */
function reconstructOptionsFromExplanation(text: string): string {
  const lettered = extractLetteredOptions(text);
  const answerIds = extractReferenceAnswerIds(text);
  const explanationPhrases = extractExplanationOptionPhrases(text);
  const remnantPhrases = extractRemnantOptionCandidates(text);
  const wrongIds = extractWrongOptionIds(text);

  if (lettered.length >= 2) {
    return repairLetteredOptions(text, lettered, explanationPhrases);
  }

  if (explanationPhrases.length < 2 || answerIds.length === 0) {
    return text;
  }

  const optionMap = new Map<string, string>();
  const sortedAnswers = Array.from(new Set(answerIds)).sort();
  const unusedRemnants = [...remnantPhrases];

  for (const [index, answerId] of sortedAnswers.entries()) {
    const phrase = explanationPhrases[index];
    if (!phrase) continue;
    optionMap.set(answerId, phrase);
    const remnantIndex = unusedRemnants.findIndex((item) => isSimilarPhrase(item, phrase));
    if (remnantIndex >= 0) unusedRemnants.splice(remnantIndex, 1);
  }

  const mentioned = new Set([...sortedAnswers, ...wrongIds]);
  const maxCode = Math.max(
    ...Array.from(mentioned, (id) => id.charCodeAt(0)),
    "D".charCodeAt(0),
  );

  for (let code = 65; code <= maxCode; code += 1) {
    const id = String.fromCharCode(code);
    if (optionMap.has(id)) continue;

    const remnant = unusedRemnants.shift();
    if (
      remnant &&
      !Array.from(optionMap.values()).some((value) => isSimilarPhrase(value, remnant))
    ) {
      optionMap.set(id, remnant);
    } else if (mentioned.has(id)) {
      optionMap.set(id, "（OCR未识别）");
    }
  }

  if (optionMap.size < 2) return text;
  return insertReconstructedOptions(text, optionMap);
}

function extractLetteredOptions(text: string): Array<{ id: string; text: string }> {
  return text
    .split("\n")
    .map((line) => {
      const match = line.match(LETTERED_OPTION_LINE_RE);
      if (!match) return null;
      return { id: match[1].toUpperCase(), text: match[2].trim() };
    })
    .filter((item): item is { id: string; text: string } => Boolean(item));
}

function extractReferenceAnswerIds(text: string): string[] {
  const match =
    text.match(/参考答案\s*[:：]?\s*([A-Ha-h](?:\s*[、,，]?\s*[A-Ha-h]){0,7})/u) ??
    text.match(/正确答案\s*[:：]?\s*([A-Ha-h](?:\s*[、,，]?\s*[A-Ha-h]){0,7})/u) ??
    text.match(/(?:^|\n)答案\s*[:：]\s*([A-Ha-h](?:\s*[、,，]?\s*[A-Ha-h]){0,7})/u);

  if (!match) return [];
  return Array.from(match[1].toUpperCase().replace(/[^A-H]/g, ""));
}

function extractWrongOptionIds(text: string): string[] {
  return Array.from(text.matchAll(/选项\s*([A-H])\s*不当选/gu), (match) =>
    match[1].toUpperCase(),
  );
}

function extractExplanationOptionPhrases(text: string): string[] {
  const explanation = sliceExplanation(text);
  if (!explanation) return [];

  const sequential = explanation.match(
    /首先是\s*([^，,。；;\n]{2,20})\s*[，,]\s*其次是\s*([^，,。；;\n]{2,20})\s*[，,](?:\s*再次是\s*([^，,。；;\n]{2,20})\s*[，,])?\s*最后是\s*([^，,。；;\n]{2,20})/u,
  );
  if (sequential) {
    return [sequential[1], sequential[2], sequential[3], sequential[4]]
      .filter((item): item is string => Boolean(item))
      .map((item) => item.replace(/[的地得]?$/u, "").trim())
      .filter((item) => item.length >= 2);
  }

  const itemized = Array.from(
    explanation.matchAll(/选项\s*([A-H])\s*[:：是为]?\s*([^，,。；;\n]{2,20})/gu),
    (match) => ({ id: match[1].toUpperCase(), text: match[2].trim() }),
  );
  if (itemized.length >= 2) {
    return itemized.sort((a, b) => a.id.localeCompare(b.id)).map((item) => item.text);
  }

  return [];
}

function extractRemnantOptionCandidates(text: string): string[] {
  const candidates: string[] = [];

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || SECTION_HEADER_RE.test(trimmed) || LETTERED_OPTION_LINE_RE.test(trimmed)) {
      continue;
    }
    if (/^[\d１２３４５６７８９０]+[.．、)]/.test(trimmed)) continue;
    if (/题干|考查|认为|应当|包括|变化/.test(trimmed) && trimmed.length > 18) continue;

    const match = trimmed.match(SHORT_OPTION_CANDIDATE_RE);
    if (!match) continue;
    const phrase = stripMarkOptionPrefix(match[1] ?? match[0]).trim();
    if (phrase.length >= 2 && phrase.length <= 16) {
      candidates.push(phrase);
    }
  }

  return Array.from(new Set(candidates));
}

function repairLetteredOptions(
  text: string,
  lettered: Array<{ id: string; text: string }>,
  explanationPhrases: string[],
): string {
  if (explanationPhrases.length === 0) return text;

  let result = text;
  for (const option of lettered) {
    if (/OCR未识别|未识别/.test(option.text)) continue;
    const repaired = explanationPhrases.find((phrase) => isSimilarPhrase(option.text, phrase));
    if (repaired && repaired !== option.text) {
      result = result.replace(
        new RegExp(`^(\\s*${option.id}[.．、:：)）]\\s*)${escapeRegExp(option.text)}\\s*$`, "mu"),
        `$1${repaired}`,
      );
    }
  }
  return result;
}

function insertReconstructedOptions(text: string, optionMap: Map<string, string>): string {
  const optionBlock = Array.from(optionMap.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, optionText]) => `${id}. ${optionText}`)
    .join("\n");

  const cleanedLines = text.split("\n").filter((line) => {
    const trimmed = line.trim();
    if (LETTERED_OPTION_LINE_RE.test(trimmed)) return false;
    if (isMarkOptionLine(trimmed)) return false;
    const remnant = trimmed.match(SHORT_OPTION_CANDIDATE_RE)?.[1];
    if (!remnant) return true;
    return !Array.from(optionMap.values()).some((value) => isSimilarPhrase(value, remnant));
  });

  const insertBefore = cleanedLines.findIndex((line) => {
    const trimmed = line.trim();
    return (
      SECTION_HEADER_RE.test(trimmed) ||
      /^参考答案/.test(trimmed) ||
      /^正确答案/.test(trimmed) ||
      /^答案解析/.test(trimmed)
    );
  });

  const index = insertBefore >= 0 ? insertBefore : cleanedLines.length;
  return cleanupImportText(
    [...cleanedLines.slice(0, index), optionBlock, ...cleanedLines.slice(index)].join("\n"),
  );
}

function sliceExplanation(text: string): string {
  const match = text.match(/(?:答案解析|解析)\s*[:：]?\s*([\s\S]+)$/u);
  // Mobile OCR often breaks CJK words across lines: 盈利能\n力
  return (match?.[1] ?? "").replace(/\n+/g, "").trim();
}

function isSimilarPhrase(left: string, right: string): boolean {
  const a = left.replace(/\s+/g, "");
  const b = right.replace(/\s+/g, "");
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;

  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length < 2) return false;

  let shared = 0;
  for (const char of new Set(shorter)) {
    if (longer.includes(char)) shared += 1;
  }
  return shared / shorter.length >= 0.6;
}

function isMarkOptionLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (SECTION_HEADER_RE.test(trimmed)) return false;
  if (LETTERED_OPTION_LINE_RE.test(trimmed)) return false;
  if (!MARK_OPTION_PREFIX_RE.test(trimmed)) return false;

  const body = stripMarkOptionPrefix(trimmed);
  return /[\u4e00-\u9fff]{2,}/u.test(body) && !OCR_NOISE_LINE_RE.test(body);
}

function stripMarkOptionPrefix(line: string): string {
  return line
    .trim()
    .replace(CHECK_MARK_PREFIX_RE, "")
    .replace(CROSS_MARK_PREFIX_RE, "")
    .replace(BOX_AS_DIGIT_PREFIX_RE, "")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
