import { findDuplicateQuestion, normalizeText, similarityScore } from "./text";
import type { DuplicateMatch, EssayPart, NewQuestionInput, Question, QuestionType } from "./types";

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
  const explanation = parts.map(formatPartExplanation).filter(Boolean).join("\n\n");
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
  const left = parseEssayQuestion(existing);
  const right = parseEssayQuestion(incoming);
  const parts = numberMergedParts([...left.parts, ...findNewEssayParts(left.parts, right.parts)]);
  const flattened = flattenEssay(left.passage || right.passage, parts);
  return {
    category: mergeEssayCategories(existing.category, incoming.category),
    ...flattened,
  };
}

export function findNewEssayParts(existing: EssayPart[], incoming: EssayPart[]): EssayPart[] {
  return incoming.filter((part) => !existing.some((item) => essayPartsMatch(item, part)));
}

export function hasAppendableEssayParts(duplicate: DuplicateMatch | null | undefined): boolean {
  return Boolean(duplicate?.appendParts && duplicate.appendParts.length > 0);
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
  if (!parent) return duplicate;
  return {
    ...duplicate,
    appendParts: findNewEssayParts(parseEssayQuestion(parent).parts, parseEssayQuestion(candidate).parts),
  };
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

  const passageKey = normalizeText(incoming.passage);
  if (passageKey) {
    for (const question of existing) {
      if (question.type && question.type !== "essay") continue;
      const other = parseEssayQuestion(question);
      const otherKey = normalizeText(other.passage);
      if (!otherKey) continue;
      const score =
        otherKey === passageKey ? 1 : similarityScore(incoming.passage, other.passage);
      if (score >= threshold && (!parent || score > similarity)) {
        parent = question;
        similarity = score;
      }
    }
  }

  if (!parent && incoming.continuation) {
    const parents = continuationParents ?? [];
    parent = [...parents].reverse().find((question) => !question.type || question.type === "essay") ?? null;
    similarity = parent ? 1 : 0;
  }

  if (!parent) return null;

  const parentParsed = parseEssayQuestion({
    stem: parent.stem,
    answer: parent.answer,
    explanation: parent.explanation,
  });
  const appendParts = findNewEssayParts(parentParsed.parts, incoming.parts);

  return {
    questionId: parent.id,
    stem: parent.stem,
    similarity,
    explanation: parent.explanation ?? "",
    appendParts,
  };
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
