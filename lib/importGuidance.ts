export const IMPORT_EXPECTED_COUNT_MAX = 200;
export const IMPORT_USER_PROMPT_MAX = 800;

export type ImportGuidance = {
  expectedCount?: number;
  alreadyRecognized?: number;
  userPrompt?: string;
};

export function parseImportGuidance(input: {
  expectedCount?: unknown;
  alreadyRecognized?: unknown;
  userPrompt?: unknown;
} = {}): ImportGuidance {
  const expectedCount = parseBoundedCount(input.expectedCount, 1, IMPORT_EXPECTED_COUNT_MAX);
  const alreadyRecognized = parseBoundedCount(input.alreadyRecognized, 0, IMPORT_EXPECTED_COUNT_MAX);
  const userPrompt = cleanupUserPrompt(input.userPrompt);

  return {
    ...(expectedCount ? { expectedCount } : {}),
    ...(alreadyRecognized ? { alreadyRecognized } : {}),
    ...(userPrompt ? { userPrompt } : {}),
  };
}

export function buildImportGuidanceText(guidance: ImportGuidance): string {
  const lines: string[] = [];
  const expectedCount = guidance.expectedCount ?? 0;
  const alreadyRecognized = guidance.alreadyRecognized ?? 0;

  if (expectedCount > 0) {
    lines.push(
      alreadyRecognized > 0
        ? `用户估计整份材料共 ${expectedCount} 道题。此前已识别 ${alreadyRecognized} 道。本批只抽取当前正文里尚未输出的题目，全部批次合计应接近 ${expectedCount} 道；不要重复已识别的题，也不要为了凑数拆题或编题。`
        : `用户估计整份材料共 ${expectedCount} 道题。请按这个数量抽取完整题目：不要明显少抽，也不要拆成更多题或编造不存在的题。`,
    );
  }

  if (guidance.userPrompt) {
    lines.push(
      "【用户补充要求】",
      guidance.userPrompt,
      "以上补充要求优先于默认抽取习惯，但不能违反 JSON 结构和入库字段要求，不能编造原文没有的题目或答案。",
    );
  }

  return lines.join("\n");
}

function parseBoundedCount(value: unknown, min: number, max: number): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value.trim(), 10)
        : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return undefined;
  return parsed;
}

function cleanupUserPrompt(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, IMPORT_USER_PROMPT_MAX);
}
