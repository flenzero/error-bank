export type ImportTextPage = {
  fileName: string;
  text: string;
};

export const TEXT_IMPORT_BATCH_CHAR_LIMIT = 6500;
export const TEXT_IMPORT_BATCH_QUESTION_LIMIT = 6;

const FALLBACK_CHUNK_CHAR_LIMIT = 5200;
const FALLBACK_OVERLAP_LINE_COUNT = 10;
const BATCH_MEMORY_TEXT_LIMIT = 2200;
const BATCH_MEMORY_QUESTION_LIMIT = 4;

export type ImportMemoryQuestion = {
  type?: string;
  category?: string;
  stem?: string;
  answer?: string[];
};

type TextUnit = {
  label: string;
  text: string;
  questionCount: number;
};

export function cleanupImportText(text: string): string {
  return text
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatTextPages(pages: ImportTextPage[], sourceLabel: string): string {
  return pages
    .map((page, index) => formatTextPage(page, index, sourceLabel))
    .filter(Boolean)
    .join("\n\n");
}

export function buildImportTextBatches(
  pages: ImportTextPage[],
  sourceLabel: string,
): string[] {
  const units = pages.flatMap((page, pageIndex) =>
    buildPageTextUnits(page, pageIndex, sourceLabel),
  );
  const batches: string[] = [];
  let currentParts: string[] = [];
  let currentChars = 0;
  let currentQuestionCount = 0;

  for (const unit of units) {
    const formattedUnit = `${unit.label}\n${unit.text}`;
    const shouldStartNewBatch =
      currentParts.length > 0 &&
      (currentChars + formattedUnit.length > TEXT_IMPORT_BATCH_CHAR_LIMIT ||
        currentQuestionCount + unit.questionCount > TEXT_IMPORT_BATCH_QUESTION_LIMIT);

    if (shouldStartNewBatch) {
      batches.push(currentParts.join("\n\n"));
      currentParts = [];
      currentChars = 0;
      currentQuestionCount = 0;
    }

    currentParts.push(formattedUnit);
    currentChars += formattedUnit.length;
    currentQuestionCount += unit.questionCount;
  }

  if (currentParts.length > 0) {
    batches.push(currentParts.join("\n\n"));
  }

  return batches.map((batch, index) =>
    [
      `【导入批次 ${index + 1}/${batches.length}】`,
      "本批已尽量按题目边界切分；请逐题抽取本批所有完整题目，不要只返回前几题。",
      batch,
    ].join("\n"),
  );
}

export function buildImportBatchMemory(
  previousText: string,
  previousQuestions: ImportMemoryQuestion[] = [],
): string {
  const previousTail = takeTextTail(previousText, BATCH_MEMORY_TEXT_LIMIT);
  const questionSummaries = previousQuestions
    .slice(-BATCH_MEMORY_QUESTION_LIMIT)
    .map(formatMemoryQuestion)
    .filter(Boolean);

  return cleanupImportText(
    [
      previousTail ? "【上一小批原文尾部】" : "",
      previousTail,
      questionSummaries.length > 0 ? "【上一小批已识别题目摘要】" : "",
      ...questionSummaries,
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

function formatTextPage(page: ImportTextPage, index: number, sourceLabel: string): string {
  const text = cleanupImportText(page.text);
  if (!text) return "";
  return `【${sourceLabel} ${index + 1}：${page.fileName}】\n${text}`;
}

function buildPageTextUnits(
  page: ImportTextPage,
  pageIndex: number,
  sourceLabel: string,
): TextUnit[] {
  const cleanText = cleanupImportText(page.text);
  if (!cleanText) return [];

  const { leading, blocks: questionBlocks } = splitIntoQuestionBlocks(cleanText);
  if (questionBlocks.length >= 2) {
    // Text before the first question number that is not that question's stem:
    // a page header, instructions, or the tail (options/answer/explanation) of
    // the previous page's last question. Kept as its own unit, in page order,
    // so it is neither lost nor glued onto question 1. It does not count
    // toward the per-batch question limit.
    const leadingUnits: TextUnit[] = splitOversizedUnit(leading, FALLBACK_CHUNK_CHAR_LIMIT).map(
      (chunk, chunkIndex) => ({
        label: `【${sourceLabel} ${pageIndex + 1}：${page.fileName} | 第一个题号之前的内容${chunkIndex === 0 ? "" : `-${chunkIndex + 1}`}】`,
        text: chunk,
        questionCount: 0,
      }),
    );
    return [
      ...(leading ? leadingUnits : []),
      ...questionBlocks.flatMap((block, blockIndex) =>
        splitOversizedUnit(block, FALLBACK_CHUNK_CHAR_LIMIT).map((chunk, chunkIndex) => ({
          label: formatUnitLabel(sourceLabel, pageIndex, page.fileName, blockIndex, chunkIndex),
          text: chunk,
          questionCount: 1,
        })),
      ),
    ];
  }

  return splitTextIntoChunks(cleanText, FALLBACK_CHUNK_CHAR_LIMIT).map((chunk, chunkIndex) => ({
    label: `【${sourceLabel} ${pageIndex + 1}-${chunkIndex + 1}：${page.fileName}】`,
    text: chunk,
    questionCount: 1,
  }));
}

function formatUnitLabel(
  sourceLabel: string,
  pageIndex: number,
  fileName: string,
  blockIndex: number,
  chunkIndex: number,
): string {
  const suffix = chunkIndex === 0 ? "" : `-${chunkIndex + 1}`;
  return `【${sourceLabel} ${pageIndex + 1}：${fileName} | 题目 ${blockIndex + 1}${suffix}】`;
}

/**
 * Split a page into one block per question. Section headers ("单选题") seen
 * before the first question prefix every block. Other text before the first
 * numbered line ("leading") is handled by what that line is:
 * - a sub-item such as "(1)" / "（一）": the leading text is the unnumbered
 *   stem of this case ("补充例题 甲公司…取得乙公司 80% 的股权"), so it opens
 *   the first block;
 * - a question number such as "1." / "第1题": the leading text is a header,
 *   instructions or the previous page's unfinished question, so it is returned
 *   separately rather than glued onto question 1.
 */
function splitIntoQuestionBlocks(text: string): { leading: string; blocks: string[] } {
  const blocks: string[][] = [];
  const contextLines: string[] = [];
  const leadingLines: string[] = [];
  let leadingUsed = false;
  let current: string[] = [];
  let hasQuestionStart = false;

  for (const line of text.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed) {
      if (current.length > 0) current.push("");
      else if (!hasQuestionStart && leadingLines.length > 0) leadingLines.push("");
      continue;
    }

    if (isUsefulContextLine(trimmed) && !hasQuestionStart) {
      contextLines.push(trimmed);
      if (contextLines.length > 3) contextLines.shift();
      continue;
    }

    if (isQuestionStartLine(trimmed)) {
      if (current.length > 0 && hasQuestionStart) {
        blocks.push(current);
      }
      if (!hasQuestionStart && leadingLines.length > 0 && isSubItemStartLine(trimmed)) {
        current = [...contextLines, ...leadingLines, line];
        leadingUsed = true;
      } else {
        current = [...contextLines, line];
      }
      hasQuestionStart = true;
      continue;
    }

    if (hasQuestionStart) {
      current.push(line);
    } else {
      leadingLines.push(line);
    }
  }

  if (current.length > 0 && hasQuestionStart) {
    blocks.push(current);
  }

  return {
    leading: leadingUsed ? "" : cleanupImportText(leadingLines.join("\n")),
    blocks: blocks
      .map((block) => cleanupImportText(block.join("\n")))
      .filter((block) => block.length >= 20),
  };
}

/** "(1)" / "（一）": a sub-question of a case rather than a new question. */
function isSubItemStartLine(line: string): boolean {
  return /^\s*[（(]\s*(?:\d{1,3}|[一二三四五六七八九十]{1,5})\s*[)）]/.test(line);
}

function isQuestionStartLine(line: string): boolean {
  if (isUsefulContextLine(line)) return false;
  if (/^\s*\d{1,3}\s*[.．、)]\s*[A-HＡ-Ｈ](?:\s|$|[，,;；、])/.test(line)) {
    return false;
  }

  return /^\s*(?:第\s*[\d０-９一二三四五六七八九十百千万]+\s*[题題问問]|(?:\d{1,3}|[一二三四五六七八九十]{1,5})\s*[.．、)]|[（(]\s*(?:\d{1,3}|[一二三四五六七八九十]{1,5})\s*[)）])\s*\S/.test(
    line,
  );
}

function isUsefulContextLine(line: string): boolean {
  return (
    /^【?\s*(?:单项选择题|单选题|多项选择题|多选题|判断题|案例分析题|计算分析题|综合题|大题|简答题|不定项选择题)/.test(
      line,
    ) ||
    /^(?:[一二三四五六七八九十]+[、.．]|第[\d一二三四五六七八九十]+[章节部分])\s*.*(?:单项选择|单选|多项选择|多选|判断|案例|计算|综合|大题|简答|练习|题库)/.test(
      line,
    ) ||
    /^━━━.+━━━$/.test(line) ||
    /^\[[^\]]{1,40}\]$/.test(line)
  );
}

function splitOversizedUnit(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  return splitTextIntoChunks(text, maxChars);
}

function splitTextIntoChunks(text: string, maxChars: number): string[] {
  const cleanText = cleanupImportText(text);
  if (!cleanText) return [];
  if (cleanText.length <= maxChars) return [cleanText];

  const chunks: string[] = [];
  const lines = cleanText.split("\n");
  let currentLines: string[] = [];
  let currentLength = 0;

  for (const line of lines) {
    if (line.length > maxChars) {
      if (currentLines.length > 0) {
        chunks.push(cleanupImportText(currentLines.join("\n")));
        currentLines = [];
        currentLength = 0;
      }

      for (let index = 0; index < line.length; index += maxChars) {
        chunks.push(line.slice(index, index + maxChars));
      }
      continue;
    }

    const nextLength = currentLength + line.length + (currentLines.length > 0 ? 1 : 0);
    if (currentLines.length > 0 && nextLength > maxChars) {
      chunks.push(cleanupImportText(currentLines.join("\n")));
      currentLines = currentLines.slice(-FALLBACK_OVERLAP_LINE_COUNT);
      currentLength = currentLines.join("\n").length;
    }

    currentLines.push(line);
    currentLength += line.length + (currentLines.length > 1 ? 1 : 0);
  }

  if (currentLines.length > 0) {
    chunks.push(cleanupImportText(currentLines.join("\n")));
  }

  return chunks.filter(Boolean);
}

function takeTextTail(text: string, maxChars: number): string {
  const cleanText = cleanupImportText(text);
  if (cleanText.length <= maxChars) return cleanText;

  const lines = cleanText.split("\n");
  const tailLines: string[] = [];
  let length = 0;

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    const nextLength = length + line.length + (tailLines.length > 0 ? 1 : 0);
    if (nextLength > maxChars) break;
    tailLines.unshift(line);
    length = nextLength;
  }

  const tail = cleanupImportText(tailLines.join("\n"));
  return tail || cleanText.slice(-maxChars);
}

function formatMemoryQuestion(question: ImportMemoryQuestion): string {
  const stem = cleanupImportText(question.stem ?? "");
  if (!stem) return "";
  const category = cleanupImportText(question.category ?? "") || "未分类";
  const type = cleanupImportText(question.type ?? "") || "未知题型";
  const answer = (question.answer ?? []).join("、") || "未填写";
  return `- ${type}｜${category}｜答案：${answer}｜题干：${stem.slice(0, 120)}`;
}
