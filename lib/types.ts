export const QUESTION_TYPES = ["single", "multiple", "judge", "essay"] as const;

export type QuestionType = (typeof QUESTION_TYPES)[number];

export type OptionItem = {
  id: string;
  text: string;
};

export type Bank = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  total: number;
  counts: Record<QuestionType, number>;
};

export type Question = {
  id: string;
  bankId: string;
  type: QuestionType;
  category: string;
  stem: string;
  options: OptionItem[];
  answer: string[];
  explanation: string;
  note: string;
  aiExplanation: string;
  aiEvidence: string;
  source: "manual" | "ai";
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
};

export type NewQuestionInput = {
  type: QuestionType;
  category?: string;
  stem: string;
  options?: OptionItem[];
  answer?: string[];
  explanation?: string;
  note?: string;
  source?: "manual" | "ai";
};

export type EssayPart = {
  label: string;
  prompt: string;
  answer: string;
  explanation: string;
};

export type DuplicateMatch = {
  questionId: string;
  stem: string;
  similarity: number;
  explanation: string;
  appendParts?: EssayPart[];
};

export type BankComparePair = {
  left: Question;
  right: Question;
  similarity: number;
};

export type BankCompareResult = {
  leftBank: Bank;
  rightBank: Bank;
  duplicatePairs: BankComparePair[];
  leftOnly: Question[];
  rightOnly: Question[];
};

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  single: "单选",
  multiple: "多选",
  judge: "判断",
  essay: "大题",
};

export function isQuestionType(value: unknown): value is QuestionType {
  return typeof value === "string" && QUESTION_TYPES.includes(value as QuestionType);
}
