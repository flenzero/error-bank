import { findDuplicateQuestion, normalizeText, similarityScore } from "./text";
import type {
  DuplicateMatch,
  EssayMergeSummary,
  EssayPart,
  NewQuestionInput,
  Question,
  QuestionType,
} from "./types";

export type { EssayPart };

export type ParsedEssay = {
  passage: string;
  parts: EssayPart[];
  continuation: boolean;
};

export type EssayDuplicateSource = Pick<Question, "id" | "stem"> & {
  type?: QuestionType;
  options?: Question["options"];
  fingerprint?: string;
  answer?: string[];
  explanation?: string;
  category?: string;
};

/**
 * A stem that continues the previous essay: "续上题", "接上例", "承上题"…,
 * optionally after a "补充例题" tag. The marker and the punctuation after it
 * are dropped so a following "（2）" still starts the line.
 */
const CONTINUATION_RE =
  /^(?:[【\[]?\s*补充例题\s*[】\]]?\s*[:：]?\s*)?(?:[（(【]\s*)?(?:续上题(?:案情)?|续上例|根据上述(?:案情|资料|材料|内容)?|接上题|接上例|承上题|承上例|同上(?:案情)?)(?:\s*[）)】])?[\s,，、:：]*/u;

const SIMPLE_LABEL_KEY_RE = /^\(\d+\)$/u;

const SUB_QUESTION_RE =
  /(?:^|\n)\s*(?<label>(?:[（(]\s*[\d０-９]+\s*(?:[-－—]\s*[\d０-９]+)?\s*[）)]|[\d０-９]+\s*[-－—]\s*[\d０-９]+\s*[.．、)]))[ \t]*/gu;

const CASE_HINT_RE = /【\s*案情背景\s*】|^案情[:：]|案情如下/u;

const PART_SIMILARITY = 0.92;

export function isEssayContinuationStem(stem: string): boolean {
  return CONTINUATION_RE.test(stem.trim());
}

export function parseEssayQuestion(
  question: Pick<NewQuestionInput, "stem" | "answer" | "explanation">,
): ParsedEssay {
  const originalStem = (question.stem ?? "").trim();
  const continuation = isEssayContinuationStem(originalStem);
  const stem = continuation ? originalStem.replace(CONTINUATION_RE, "").trim() : originalStem;
  const starts = findSubQuestionStarts(stem);

  let passage = "";
  const partSeeds: Array<{ label: string; prompt: string }> = [];

  if (starts.length === 0) {
    if (continuation) {
      const label = extractLeadingLabel(stem);
      partSeeds.push({
        label: label?.label ?? "",
        prompt: label ? label.rest : stem,
      });
    } else if (CASE_HINT_RE.test(stem)) {
      passage = stem;
      if (joinAnswer(question.answer) || (question.explanation ?? "").trim()) {
        partSeeds.push({ label: "", prompt: "" });
      }
    } else {
      partSeeds.push({ label: "", prompt: stem });
    }
  } else {
    const intro = stem.slice(0, starts[0].index).trim();
    if (!continuation) passage = intro;
    for (const [index, start] of starts.entries()) {
      const end = starts[index + 1]?.index ?? stem.length;
      const prompt = stem.slice(start.bodyIndex, end).trim();
      partSeeds.push({ label: start.label, prompt });
    }
  }

  const answers = splitByPartLabels(joinAnswer(question.answer), partSeeds);
  const explanations = splitByPartLabels((question.explanation ?? "").trim(), partSeeds);
  const parts = partSeeds
    .map((part, index) => ({
      label: part.label,
      prompt: part.prompt,
      answer: answers[index] ?? "",
      explanation: explanations[index] ?? "",
    }))
    .filter((part) => part.label || part.prompt || part.answer);

  return { passage, parts, continuation };
}

/**
 * An essay answer split per sub-question for display, or null when it does
 * not split cleanly: fewer than two labeled sub-questions, a label missing
 * from the answer or out of order, or text before the first label (which the
 * split would hide).
 */
export function splitEssayAnswerForDisplay(
  question: Pick<NewQuestionInput, "stem" | "answer" | "explanation">,
): Array<{ label: string; answer: string }> | null {
  const parsed = parseEssayQuestion(question);
  if (parsed.parts.length < 2 || parsed.parts.some((part) => !part.label)) return null;

  const text = joinAnswer(question.answer);
  const found = parsed.parts.map((part) => findPartLabel(text, part.label));
  let previousStart = -1;
  for (const position of found) {
    if (!position || position.start <= previousStart) return null;
    previousStart = position.start;
  }
  if (text.slice(0, found[0]?.start ?? 0).trim()) return null;

  return parsed.parts.map((part) => ({ label: part.label, answer: part.answer }));
}

export function flattenEssay(passage: string, parts: EssayPart[]): {
  stem: string;
  answer: string[];
  explanation: string;
} {
  const stem = [passage, ...parts.map(formatPartPrompt)].filter(Boolean).join("\n\n");
  const answer = parts.map(formatPartAnswer).filter(Boolean);
  // With no explanation for any part, labels alone ("（1）\n\n（2）") are noise.
  const explanation = parts.some((part) => part.explanation.trim())
    ? parts.map(formatPartExplanation).filter(Boolean).join("\n\n")
    : "";
  return {
    stem,
    answer: answer.length > 0 ? [answer.join("\n\n")] : [],
    explanation,
  };
}

export function mergeEssayCategories(left?: string, right?: string): string {
  const values = [...splitCategories(left), ...splitCategories(right)];
  return [...new Set(values)].join("；") || "未分类";
}

export function splitCategories(value?: string): string[] {
  return (value ?? "")
    .split(/[；;]/)
    .map((item) => item.trim())
    .filter((item) => item && item !== "未分类");
}

export function questionHasCategory(question: Pick<Question, "category">, category: string): boolean {
  if (category === "all") return true;
  if (question.category === category) return true;
  return splitCategories(question.category).includes(category);
}

export function mergeEssayInput(
  existing: Pick<NewQuestionInput, "stem" | "answer" | "explanation" | "category">,
  incoming: Pick<NewQuestionInput, "stem" | "answer" | "explanation" | "category">,
): Pick<NewQuestionInput, "category" | "stem" | "answer" | "explanation"> {
  const plan = planEssayMerge(existing, incoming);
  return {
    category: mergeEssayCategories(existing.category, incoming.category),
    ...flattenEssay(plan.passage, plan.parts),
  };
}

type EssayText = Pick<NewQuestionInput, "stem" | "answer" | "explanation">;

type EssayMergePlan = {
  passage: string;
  parts: EssayPart[];
  /** The merged parts that are new or changed, for the import preview. */
  changed: EssayPart[];
  summary: EssayMergeSummary;
};

/**
 * Merge an incoming essay into the same essay already in the bank without
 * writing anything twice. Parts are matched by label and prompt, or by
 * answer content when the AI worded a "根据答案整理" prompt differently; a
 * matched part keeps whichever answer and explanation is more complete. An
 * incoming part whose answer is already in the bank adds nothing. Only parts
 * with new content are appended. The more complete background is kept once.
 */
function planEssayMerge(existing: EssayText, incoming: EssayText): EssayMergePlan {
  const left = parseEssayQuestion(existing);
  const right = parseEssayQuestion(incoming);
  const summary: EssayMergeSummary = { added: 0, updated: 0, passage: false, restructured: false };

  // An unnumbered question holds its background, requirement and whole
  // answer in one block. When the incoming essay is the same question split
  // into numbered sub-questions, it replaces the block instead of being
  // appended after a second copy of the background.
  const existingIsBlock = isSingleBlock(left);
  const incomingIsBlock = isUnnumbered(right);
  if (existingIsBlock && isNumbered(right)) {
    if (blockCoveredBy(left.parts[0], right)) {
      const parts = right.parts.map((part) => ({ ...part }));
      return { passage: right.passage, parts, changed: parts, summary: { ...summary, restructured: true } };
    }
  }
  // Both unnumbered: one block, kept in its more complete wording.
  if (existingIsBlock && incomingIsBlock) {
    const part = { ...left.parts[0] };
    let changed = improvePart(part, right.parts[0]);
    if (isMoreComplete(right.parts[0].prompt, part.prompt)) {
      part.prompt = right.parts[0].prompt;
      changed = true;
    }
    return {
      passage: "",
      parts: [part],
      changed: changed ? [part] : [],
      summary: { ...summary, updated: changed ? 1 : 0 },
    };
  }

  const parts = left.parts.map((part) => ({ ...part }));
  const existingCount = parts.length;
  const existingAnswers = left.parts.map((part) => part.answer).join("\n");
  const changedIndexes = new Set<number>();

  for (const part of right.parts) {
    // An answer to the passage as a whole, not a sub-question: it can only
    // complete the bank's own whole-passage answer.
    if (!part.label && !part.prompt) {
      const index = parts.slice(0, existingCount).findIndex((item) => !item.label && !item.prompt);
      if (index >= 0 && improvePart(parts[index], part)) {
        if (!changedIndexes.has(index)) summary.updated += 1;
        changedIndexes.add(index);
      }
      continue;
    }
    const matchIndex = findMatchingPart(parts.slice(0, existingCount), part, right.continuation);
    if (matchIndex >= 0) {
      if (improvePart(parts[matchIndex], part)) {
        if (!changedIndexes.has(matchIndex)) summary.updated += 1;
        changedIndexes.add(matchIndex);
      }
      continue;
    }
    // An unnumbered copy of a numbered essay has no part of its own to add.
    if (incomingIsBlock) continue;
    // Already in the bank, perhaps spread over several sub-questions.
    if (isComparable(part.answer) && coveredRatio(part.answer, existingAnswers) >= COVERED) continue;
    // An unnumbered block answers all its sub-questions in one piece. A
    // numbered part whose answer is mostly there restates the block, and
    // adding it would write the block's case data and answer twice.
    if (existingIsBlock && isComparable(part.answer) && coveredRatio(part.answer, existingAnswers) >= MOSTLY_COVERED) {
      continue;
    }
    changedIndexes.add(parts.length);
    parts.push({ ...part });
    summary.added += 1;
  }

  let passage = left.passage;
  // An unnumbered block carries its own background.
  if (right.passage && !existingIsBlock) {
    const takeIncoming = passage
      ? isMoreComplete(right.passage, passage)
      : coveredRatio(right.passage, existing.stem ?? "") < COVERED;
    if (takeIncoming) {
      passage = right.passage;
      summary.passage = true;
    }
  }

  const numbered = numberMergedParts(parts);
  return {
    passage,
    parts: numbered,
    changed: numbered.filter((_, index) => changedIndexes.has(index)),
    summary,
  };
}

export function hasAppendableEssayParts(duplicate: DuplicateMatch | null | undefined): boolean {
  if (duplicate?.merge) return essayMergeChanges(duplicate.merge);
  return Boolean(duplicate?.appendParts && duplicate.appendParts.length > 0);
}

/** "与已有大题是同一题，将合并：补全背景资料、新增 1 个小问" for the import preview. */
export function describeEssayMerge(duplicate: DuplicateMatch): string {
  const merge = duplicate.merge;
  if (!merge) return `题干与已有大题重复，将续写 ${duplicate.appendParts?.length ?? 0} 个新小题`;
  const changes: string[] = [];
  if (merge.restructured) changes.push(`按小问重新整理为 ${duplicate.appendParts?.length ?? 0} 个小问`);
  if (merge.passage) changes.push("补全背景资料");
  if (merge.updated > 0) changes.push(`用更完整的内容替换 ${merge.updated} 处`);
  if (merge.added > 0) changes.push(`新增 ${merge.added} 个小问`);
  return `与已有大题是同一题，将合并：${changes.join("、")}；已有的内容不会重复写入`;
}

function essayMergeChanges(summary: EssayMergeSummary): boolean {
  return summary.restructured || summary.passage || summary.updated > 0 || summary.added > 0;
}

function essayMergeMatch(
  parent: EssayDuplicateSource,
  candidate: EssayText,
  similarity: number,
): DuplicateMatch {
  const plan = planEssayMerge(parent, candidate);
  return {
    questionId: parent.id,
    stem: parent.stem,
    similarity,
    explanation: parent.explanation ?? "",
    appendParts: plan.changed,
    merge: plan.summary,
  };
}

/** How much of a merged part's text must already be elsewhere to count as there. */
const COVERED = 0.9;
/** A part with this much of its answer in an unnumbered block restates it. */
const MOSTLY_COVERED = 0.5;
/** Shorter answers ("不成立") turn up inside other answers by chance. */
const MIN_COMPARABLE_LENGTH = 30;

/** A background shorter than this is too generic to match by containment. */
const MIN_BACKGROUND_LENGTH = 60;
/** A cropped copy keeps most of the text; a short shared intro does not. */
const MIN_BACKGROUND_LENGTH_RATIO = 0.6;

/** The case text two copies of one essay share: its passage, or its single unnumbered block. */
function essayBackground(parsed: ParsedEssay): string {
  if (parsed.passage) return parsed.passage;
  return isSingleBlock(parsed) && !parsed.continuation ? parsed.parts[0].prompt : "";
}

/**
 * Overall similarity, or, when one copy lost lines to cropping, how much of
 * the shorter copy the longer one contains.
 */
function backgroundSimilarity(left: string, right: string): number {
  const leftKey = normalizeText(left);
  const rightKey = normalizeText(right);
  if (leftKey === rightKey) return 1;
  const similarity = similarityScore(left, right);
  const [shorter, longer] = leftKey.length <= rightKey.length ? [left, right] : [right, left];
  const shorterLength = Math.min(leftKey.length, rightKey.length);
  const longerLength = Math.max(leftKey.length, rightKey.length);
  if (shorterLength < MIN_BACKGROUND_LENGTH || shorterLength < longerLength * MIN_BACKGROUND_LENGTH_RATIO) {
    return similarity;
  }
  return Math.max(similarity, coveredRatio(shorter, longer));
}

/**
 * How alike two essays are as copies of one question, and whether the text
 * compared is identical. Copies share their background. An unnumbered block
 * and a numbered copy may not: the numbered copy can move the case data into
 * its sub-questions, leaving a short passage. So those two are also compared
 * whole, background, sub-questions and answers, one copy inside the other.
 */
function essayCopyMatch(left: ParsedEssay, right: ParsedEssay): { score: number; exact: boolean } {
  let score = 0;
  let exact = false;
  const leftBackground = essayBackground(left);
  const rightBackground = essayBackground(right);
  if (normalizeText(leftBackground) && normalizeText(rightBackground)) {
    score = backgroundSimilarity(leftBackground, rightBackground);
    exact = normalizeText(leftBackground) === normalizeText(rightBackground);
  }
  const blockAndNumbered =
    (isUnnumbered(left) && isNumbered(right)) || (isNumbered(left) && isUnnumbered(right));
  if (blockAndNumbered) score = Math.max(score, copyContainment(essayWholeText(left), essayWholeText(right)));
  return { score, exact };
}

/** How much of one text the other holds, whichever way round is higher. */
function copyContainment(left: string, right: string): number {
  const leftLength = normalizeText(left).length;
  const rightLength = normalizeText(right).length;
  return Math.max(
    leftLength >= MIN_BACKGROUND_LENGTH ? coveredRatio(left, right) : 0,
    rightLength >= MIN_BACKGROUND_LENGTH ? coveredRatio(right, left) : 0,
  );
}

function essayWholeText(parsed: ParsedEssay): string {
  return [parsed.passage, ...parsed.parts.flatMap((part) => [part.prompt, part.answer, part.explanation])]
    .filter(Boolean)
    .join("\n");
}

function isSingleBlock(parsed: ParsedEssay): boolean {
  return !parsed.passage && parsed.parts.length === 1 && !parsed.parts[0].label;
}

/** One question with no sub-question labels: background, requirement and answer in one block. */
function isUnnumbered(parsed: ParsedEssay): boolean {
  return isSingleBlock(parsed) && !parsed.continuation;
}

/** A question of its own split into labeled sub-questions. */
function isNumbered(parsed: ParsedEssay): boolean {
  return !parsed.continuation && parsed.parts.some((part) => part.label);
}

function blockCoveredBy(block: EssayPart, essay: ParsedEssay): boolean {
  const stem = [essay.passage, ...essay.parts.map((part) => part.prompt)].join("\n");
  const answers = essay.parts.map((part) => part.answer).join("\n");
  const explanations = essay.parts.map((part) => part.explanation).join("\n");
  return (
    coveredRatio(block.prompt, stem) >= COVERED &&
    coveredRatio(block.answer, answers) >= COVERED &&
    coveredRatio(block.explanation, explanations) >= COVERED
  );
}

function findMatchingPart(existing: EssayPart[], part: EssayPart, continuation: boolean): number {
  const byPrompt = existing.findIndex((item) => essayPartsMatch(item, part));
  if (byPrompt >= 0) return byPrompt;
  if (!isComparable(part.answer)) return -1;

  // The same label with the same answer, one copy fuller than the other.
  // A continuation restarts its numbering, so its labels say nothing.
  if (!continuation && part.label) {
    const byLabel = existing.findIndex(
      (item) =>
        labelKey(item.label) === labelKey(part.label) &&
        isComparable(item.answer) &&
        (coveredRatio(part.answer, item.answer) >= COVERED ||
          coveredRatio(item.answer, part.answer) >= COVERED),
    );
    if (byLabel >= 0) return byLabel;
  }

  // A reworded prompt whose answer is already there.
  return existing.findIndex((item) => coveredRatio(part.answer, item.answer) >= COVERED);
}

function improvePart(target: EssayPart, incoming: EssayPart): boolean {
  let changed = false;
  if (isMoreComplete(incoming.answer, target.answer)) {
    target.answer = incoming.answer;
    changed = true;
  }
  if (isMoreComplete(incoming.explanation, target.explanation)) {
    target.explanation = incoming.explanation;
    changed = true;
  }
  return changed;
}

/**
 * `next` holds what `current` says and more: a copy that lost lines to OCR
 * cropping gives way to the full one. Two copies differing only by OCR slips
 * cover each other equally, and the one in the bank stays.
 */
function isMoreComplete(next: string, current: string): boolean {
  if (!normalizeText(next)) return false;
  if (!normalizeText(current)) return true;
  const currentInNext = coveredRatio(current, next);
  return currentInNext >= COVERED && currentInNext > coveredRatio(next, current);
}

function isComparable(text: string): boolean {
  return normalizeText(text).length >= MIN_COMPARABLE_LENGTH;
}

/**
 * A line-start label two copies of one question may write differently:
 * "已知①" transcribed again as "（1）资料：", "资料一：", "a.". Amounts such
 * as "1 200" or "(33 000)" are not labels.
 */
const LINE_LABEL_RE =
  /^\s*(?:已知|资料|要求)?\s*(?:[（(]\s*(?:[\d０-９]{1,2}|[一二三四五六七八九十]{1,3})\s*[）)]|[\d０-９]{1,2}\s*[.．、]|[一二三四五六七八九十]{1,3}\s*[.．、:：]|[a-zA-Z]\s*[.．、)）]|[①-⑳])\s*(?:资料|已知|要求)?\s*[:：]?/u;

/**
 * The share of `text`, by length, whose lines and sentences already appear
 * in `within`. Comparing piece by piece ignores spacing and punctuation, and
 * lets an OCR slip cost only the sentence it is in. A line found under
 * another label counts, all but its label.
 */
function coveredRatio(text: string, within: string): number {
  const haystack = normalizeText(within);
  let total = 0;
  let found = 0;
  for (const line of text.split(/[\n。；;！？!?]/u)) {
    const key = normalizeText(line);
    if (!key) continue;
    total += key.length;
    if (haystack.includes(key)) {
      found += key.length;
      continue;
    }
    const label = LINE_LABEL_RE.exec(line);
    const rest = label ? normalizeText(line.slice(label[0].length)) : "";
    if (rest && haystack.includes(rest)) found += rest.length;
  }
  return total === 0 ? 1 : found / total;
}

export function annotateImportDuplicates(
  inputs: NewQuestionInput[],
  existingQuestions: EssayDuplicateSource[],
): Array<{ question: NewQuestionInput; duplicate: DuplicateMatch | null }> {
  const pool: EssayDuplicateSource[] = existingQuestions.map((question) => ({ ...question }));
  const sessionEssays: EssayDuplicateSource[] = [];
  const results: Array<{ question: NewQuestionInput; duplicate: DuplicateMatch | null }> = [];

  for (const [index, input] of inputs.entries()) {
    const duplicate = findImportDuplicate(input, pool, { continuationParents: sessionEssays });
    if (hasAppendableEssayParts(duplicate)) {
      const parent = pool.find((question) => question.id === duplicate?.questionId);
      if (parent) {
        const merged = mergeEssayInput(parent, input);
        parent.category = merged.category;
        parent.stem = merged.stem;
        parent.answer = merged.answer;
        parent.explanation = merged.explanation;
        if (!sessionEssays.some((question) => question.id === parent.id)) {
          sessionEssays.push(parent);
        }
      }
    } else if (!duplicate) {
      const preview: EssayDuplicateSource = {
        id: `preview-${index}`,
        type: input.type,
        stem: input.stem,
        options: input.options,
        answer: input.answer,
        explanation: input.explanation,
        category: input.category,
        fingerprint: "",
      };
      pool.push(preview);
      if (input.type === "essay") sessionEssays.push(preview);
    }

    results.push({ question: input, duplicate });
  }

  return results;
}

export function findImportDuplicate(
  candidate: Pick<NewQuestionInput, "stem" | "options" | "type" | "answer" | "explanation" | "category">,
  existing: EssayDuplicateSource[],
  options: { continuationParents?: EssayDuplicateSource[]; threshold?: number } = {},
): DuplicateMatch | null {
  const threshold = options.threshold ?? 0.9;
  if (candidate.type === "essay") {
    const essayMatch = findEssayDuplicate(candidate, existing, options.continuationParents, threshold);
    if (essayMatch) return essayMatch;
  }

  const duplicate = findDuplicateQuestion(candidate, existing, threshold);
  if (!duplicate || candidate.type !== "essay") return duplicate;

  const parent = existing.find((question) => question.id === duplicate.questionId);
  if (!parent || (parent.type && parent.type !== "essay")) return duplicate;
  return essayMergeMatch(parent, candidate, duplicate.similarity);
}

function findEssayDuplicate(
  candidate: Pick<NewQuestionInput, "stem" | "answer" | "explanation">,
  existing: EssayDuplicateSource[],
  continuationParents: EssayDuplicateSource[] | undefined,
  threshold: number,
): DuplicateMatch | null {
  const incoming = parseEssayQuestion(candidate);
  let parent: EssayDuplicateSource | null = null;
  let similarity = 0;

  let parentExact = false;
  for (const question of existing) {
    if (question.type && question.type !== "essay") continue;
    const { score, exact } = essayCopyMatch(incoming, parseEssayQuestion(question));
    if (score < threshold) continue;
    // The same text beats a copy that merely contains it.
    if (!parent || (exact && !parentExact) || (exact === parentExact && score > similarity)) {
      parent = question;
      similarity = score;
      parentExact = exact;
    }
  }

  if (!parent && incoming.continuation) {
    const parents = continuationParents ?? [];
    parent = [...parents].reverse().find((question) => !question.type || question.type === "essay") ?? null;
    similarity = parent ? 1 : 0;
  }

  if (!parent) return null;
  return essayMergeMatch(parent, candidate, similarity);
}

function essayPartsMatch(left: EssayPart, right: EssayPart): boolean {
  const leftKey = essayPartKey(left);
  const rightKey = essayPartKey(right);
  if (!leftKey || !rightKey) return false;
  if (leftKey === rightKey) return true;
  return similarityScore(left.prompt || left.label, right.prompt || right.label) >= PART_SIMILARITY;
}

function essayPartKey(part: EssayPart): string {
  return normalizeText(`${part.label}${part.prompt}`);
}

function findSubQuestionStarts(stem: string): Array<{ index: number; bodyIndex: number; label: string }> {
  const starts: Array<{ index: number; bodyIndex: number; label: string }> = [];
  const matcher = new RegExp(SUB_QUESTION_RE.source, SUB_QUESTION_RE.flags);
  for (const match of stem.matchAll(matcher)) {
    const label = (match.groups?.label ?? "").replace(/\s+/g, "");
    const index = match.index + (match[0].startsWith("\n") ? 1 : 0);
    starts.push({
      index,
      bodyIndex: match.index + match[0].length,
      label,
    });
  }
  return starts;
}

function extractLeadingLabel(stem: string): { label: string; rest: string } | null {
  const match = /^(?<label>(?:[（(]\s*[\d０-９]+\s*(?:[-－—]\s*[\d０-９]+)?\s*[）)]|[\d０-９]+\s*[-－—]\s*[\d０-９]+\s*[.．、)]))[ \t]*/u.exec(
    stem,
  );
  if (!match) return null;
  return {
    label: (match.groups?.label ?? "").replace(/\s+/g, ""),
    rest: stem.slice(match[0].length).trim(),
  };
}

/**
 * Give merged parts labels the stem and answer can be paired by: a part with
 * a prompt but no label, or with a label an earlier part already uses, gets a
 * number. When every label is a plain "（n）", all parts are renumbered in
 * order; otherwise only those parts get the next unused number.
 */
function numberMergedParts(parts: EssayPart[]): EssayPart[] {
  if (parts.length < 2) return parts;
  const keys = parts.map((part) => labelKey(part.label));
  const needsNumber = parts.map(
    (part, index) => Boolean(part.prompt) && (!keys[index] || keys.indexOf(keys[index]) !== index),
  );
  if (!needsNumber.some(Boolean)) return parts;

  if (keys.every((key) => !key || SIMPLE_LABEL_KEY_RE.test(key))) {
    let next = 0;
    return parts.map((part) =>
      part.label || part.prompt ? { ...part, label: `（${(next += 1)}）` } : part,
    );
  }

  const used = new Set(keys.filter(Boolean));
  let next = 1;
  return parts.map((part, index) => {
    if (!needsNumber[index]) return part;
    while (used.has(`(${next})`)) next += 1;
    used.add(`(${next})`);
    return { ...part, label: `（${next}）` };
  });
}

function labelKey(label: string): string {
  return label.normalize("NFKC").replace(/\s+/g, "");
}

function splitByPartLabels(text: string, parts: Array<{ label: string }>): string[] {
  if (parts.length === 0) return [];
  if (!text) return parts.map(() => "");
  if (parts.length === 1) return [withoutLeadingLabel(text, parts[0].label)];

  const labeled = parts.map((part) => part.label).filter(Boolean);
  if (labeled.length === 0) return [text, ...Array.from({ length: parts.length - 1 }, () => "")];

  const values = Array.from({ length: parts.length }, () => "");
  const positions = parts.map((part) => (part.label ? findPartLabel(text, part.label) : null));

  for (const [index, found] of positions.entries()) {
    if (!found) continue;
    const next = positions.find(
      (position, positionIndex) => positionIndex > index && position && position.start > found.start,
    );
    values[index] = text.slice(found.end, next?.start).trim();
  }

  if (values.every((item) => !item)) values[0] = text;
  return values;
}

/**
 * Where a sub-question's label ("（1）") starts its answer. The answer often
 * writes it with other bracket/digit widths ("(1)"), so those count as the
 * same label; a label at the start of a line wins over one inside a sentence.
 */
function findPartLabel(text: string, label: string): { start: number; end: number } | null {
  const pattern = partLabelPattern(label);
  if (!pattern) return null;
  const atLineStart = new RegExp(`(?:^|\\n)[ \\t]*(${pattern})`, "u").exec(text);
  if (atLineStart) {
    const start = atLineStart.index + atLineStart[0].length - atLineStart[1].length;
    return { start, end: start + atLineStart[1].length };
  }
  const anywhere = new RegExp(pattern, "u").exec(text);
  return anywhere ? { start: anywhere.index, end: anywhere.index + anywhere[0].length } : null;
}

function partLabelPattern(label: string): string {
  return Array.from(label.normalize("NFKC").replace(/\s+/g, ""))
    .map((char) => {
      if (char === "(") return "[（(]";
      if (char === ")") return "[)）]";
      if (/^\d$/.test(char)) return `[${char}${String.fromCharCode(char.charCodeAt(0) + 0xfee0)}]`;
      if (/^[-－—–]$/.test(char)) return "[-－—–]";
      if (char === ".") return "[.．]";
      return char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("\\s*");
}

function joinAnswer(answer?: string[]): string {
  return (answer ?? []).map((item) => item.trim()).filter(Boolean).join("\n\n");
}

/** A lone sub-question's answer drops its own leading label ("（1）…"). */
function withoutLeadingLabel(text: string, label: string): string {
  const pattern = label ? partLabelPattern(label) : "";
  if (!pattern) return text;
  const match = new RegExp(`^\\s*(?:${pattern})[ \\t]*`, "u").exec(text);
  return match ? text.slice(match[0].length).trim() : text;
}

function formatPartPrompt(part: EssayPart): string {
  return withLabel(part.label, part.prompt);
}

function formatPartAnswer(part: EssayPart): string {
  return withLabel(part.label, part.answer);
}

function formatPartExplanation(part: EssayPart): string {
  return withLabel(part.label, part.explanation);
}

/** A table starts its own line after the label, or it loses its header row. */
function withLabel(label: string, text: string): string {
  const body = text.trim();
  if (!label || !body) return label || body;
  return /^[|｜]/.test(body) ? `${label}\n${body}` : `${label} ${body}`;
}
