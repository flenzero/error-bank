import { filterDuplicateCandidates, findDuplicateQuestion, questionComparisonText } from "./text";
import type { BankCompareResult, NewQuestionInput, Question } from "./types";

function buildFingerprintIndex(questions: Question[]) {
  const index = new Map<string, Question[]>();
  for (const question of questions) {
    const fingerprint = question.fingerprint || questionComparisonText(question);
    const bucket = index.get(fingerprint);
    if (bucket) {
      bucket.push(question);
      continue;
    }
    index.set(fingerprint, [question]);
  }
  return index;
}

export function compareQuestionSets(
  leftQuestions: Question[],
  rightQuestions: Question[],
): Pick<BankCompareResult, "duplicatePairs" | "leftOnly" | "rightOnly"> {
  const matchedLeftIds = new Set<string>();
  const matchedRightIds = new Set<string>();
  const duplicatePairs: BankCompareResult["duplicatePairs"] = [];
  const rightByFingerprint = buildFingerprintIndex(rightQuestions);
  const unmatchedRightQuestions = () =>
    rightQuestions.filter((question) => !matchedRightIds.has(question.id));

  for (const left of leftQuestions) {
    if (matchedLeftIds.has(left.id)) continue;

    const leftFingerprint = left.fingerprint || questionComparisonText(left);
    const exactMatches = (rightByFingerprint.get(leftFingerprint) ?? []).filter(
      (question) => !matchedRightIds.has(question.id),
    );
    if (exactMatches.length > 0) {
      const right = exactMatches[0];
      matchedLeftIds.add(left.id);
      matchedRightIds.add(right.id);
      duplicatePairs.push({
        left,
        right,
        similarity: 1,
      });
      continue;
    }

    const duplicate = findDuplicateQuestion(left, filterDuplicateCandidates(left, unmatchedRightQuestions()));
    if (!duplicate) continue;

    const right = rightQuestions.find((question) => question.id === duplicate.questionId);
    if (!right || matchedRightIds.has(right.id)) continue;

    matchedLeftIds.add(left.id);
    matchedRightIds.add(right.id);
    duplicatePairs.push({
      left,
      right,
      similarity: duplicate.similarity,
    });
  }

  return {
    duplicatePairs,
    leftOnly: leftQuestions.filter((question) => !matchedLeftIds.has(question.id)),
    rightOnly: rightQuestions.filter((question) => !matchedRightIds.has(question.id)),
  };
}

export function questionToNewQuestionInput(question: Question): NewQuestionInput {
  return {
    type: question.type,
    category: question.category,
    stem: question.stem,
    options: question.options,
    answer: question.answer,
    explanation: question.explanation,
    note: question.note,
    source: question.source,
  };
}
