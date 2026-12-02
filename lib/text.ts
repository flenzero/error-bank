import type { DuplicateMatch, NewQuestionInput, Question } from "./types";

/**
 * NFKC (full-width punctuation and digits to half-width), except circled
 * numbers: NFKC turns "①" into "1", so "A. ①②" would read "A. 12" and
 * "①将子公司…" would lose its marker.
 */
export function normalizeKeepingCircledNumbers(text: string): string {
  return text
    .split(/([\u2460-\u2473\u3251-\u325f\u32b1-\u32bf])/u)
    .map((part, index) => (index % 2 === 1 ? part : part.normalize("NFKC")))
    .join("");
}

export function normalizeText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{Script=Han}\p{Letter}\p{Number}]+/gu, "");
}

export function questionComparisonText(question: Pick<NewQuestionInput, "stem" | "options">): string {
  const optionText = (question.options ?? [])
    .map((option) => `${option.id}${option.text}`)
    .join("");
  return normalizeText(`${question.stem}${optionText}`);
}

export function explanationDiffers(existing?: string, incoming?: string): boolean {
  const next = (incoming ?? "").trim();
  if (!next) return false;
  return next !== (existing ?? "").trim();
}

export function similarityScore(left: string, right: string): number {
  const a = normalizeText(left);
  const b = normalizeText(right);
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  if (a === b) return 1;

  const maxLength = Math.max(a.length, b.length);
  if (Math.abs(a.length - b.length) > maxLength * 0.35) return 0;

  const previous = new Array(b.length + 1);
  const current = new Array(b.length + 1);

  for (let index = 0; index <= b.length; index += 1) {
    previous[index] = index;
  }

  for (let row = 1; row <= a.length; row += 1) {
    current[0] = row;
    for (let column = 1; column <= b.length; column += 1) {
      const substitutionCost = a[row - 1] === b[column - 1] ? 0 : 1;
      current[column] = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + substitutionCost,
      );
    }

    for (let index = 0; index <= b.length; index += 1) {
      previous[index] = current[index];
    }
  }

  return Math.max(0, 1 - previous[b.length] / maxLength);
}

function duplicateCandidateLengthRange(length: number) {
  return {
    minLength: Math.floor(length * 0.65),
    maxLength: Math.ceil(length * 1.35),
  };
}

export function filterDuplicateCandidates<
  T extends Pick<Question, "id" | "stem" | "options" | "fingerprint">,
>(
  candidate: Pick<NewQuestionInput, "stem" | "options">,
  existing: T[],
): T[] {
  const candidateFingerprint = questionComparisonText(candidate);
  const { minLength, maxLength } = duplicateCandidateLengthRange(candidateFingerprint.length);

  return existing.filter((question) => {
    const existingFingerprint =
      question.fingerprint || questionComparisonText(question);
    if (existingFingerprint === candidateFingerprint) return true;
    const length = existingFingerprint.length;
    return length >= minLength && length <= maxLength;
  });
}

export function findDuplicateQuestion(
  candidate: Pick<NewQuestionInput, "stem" | "options">,
  existing: Array<
    Pick<Question, "id" | "stem" | "options" | "fingerprint"> & { explanation?: string }
  >,
  threshold = 0.9,
): DuplicateMatch | null {
  const candidateFingerprint = questionComparisonText(candidate);
  let best: DuplicateMatch | null = null;

  for (const question of filterDuplicateCandidates(candidate, existing)) {
    const existingFingerprint =
      question.fingerprint || questionComparisonText(question);
    const similarity =
      candidateFingerprint === existingFingerprint
        ? 1
        : similarityScore(candidateFingerprint, existingFingerprint);

    if (similarity >= threshold && (!best || similarity > best.similarity)) {
      best = {
        questionId: question.id,
        stem: question.stem,
        similarity,
        explanation: question.explanation ?? "",
      };
    }
  }

  return best;
}
