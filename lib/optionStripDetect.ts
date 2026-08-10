export type OptionStrip = {
  y: number;
  height: number;
};

/**
 * Detect quiz-app option pills by left-side green/teal/red accents.
 * Works on color ImageData (before grayscale OCR enhancement).
 */
export function detectOptionStrips(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): OptionStrip[] {
  if (width < 40 || height < 80) return [];

  const leftEnd = Math.max(8, Math.floor(width * 0.22));
  const rowScores = new Float32Array(height);

  for (let y = 0; y < height; y += 1) {
    let accent = 0;
    let samples = 0;
    for (let x = 0; x < leftEnd; x += 2) {
      const index = (y * width + x) * 4;
      if (isOptionAccent(data[index], data[index + 1], data[index + 2])) {
        accent += 1;
      }
      samples += 1;
    }
    rowScores[y] = samples > 0 ? accent / samples : 0;
  }

  const threshold = 0.045;
  const minHeight = Math.max(14, Math.round(height * 0.018));
  const maxHeight = Math.max(minHeight + 8, Math.round(height * 0.09));
  const strips: OptionStrip[] = [];

  let y = Math.floor(height * 0.12);
  const yEnd = Math.floor(height * 0.82);
  while (y < yEnd) {
    if (rowScores[y] < threshold) {
      y += 1;
      continue;
    }

    const start = y;
    while (y < yEnd && rowScores[y] >= threshold * 0.55) {
      y += 1;
    }
    const rawHeight = y - start;
    if (rawHeight < minHeight || rawHeight > maxHeight) continue;

    const pad = Math.max(2, Math.round(rawHeight * 0.15));
    const top = Math.max(0, start - pad);
    const bottom = Math.min(height, y + pad);
    strips.push({ y: top, height: bottom - top });
  }

  return mergeNearbyStrips(strips, Math.round(minHeight * 0.6)).slice(0, 8);
}

export function mergeOptionStripTexts(
  fullText: string,
  stripTexts: string[],
): string {
  const options = stripTexts
    .map(cleanStripOptionText)
    .filter((text) => text.length >= 2)
    .slice(0, 8);

  if (options.length < 2) return fullText;

  const optionBlock = options
    .map((text, index) => `${String.fromCharCode(65 + index)}. ${text}`)
    .join("\n");

  const lines = fullText.split("\n");
  const insertBefore = lines.findIndex((line) =>
    /^(?:参考答案|我的答案|正确答案|答案解析|解析|知识点)/u.test(line.trim()),
  );

  const withoutOldOptions = lines.filter((line) => {
    const trimmed = line.trim();
    if (/^[A-H][.．、:：)）]\s*\S/.test(trimmed)) return false;
    if (/^[√✓✔×✕vVxX8]\s*[\u4e00-\u9fff]/.test(trimmed)) return false;
    if (/^[\u4e00-\u9fff·]{2,16}$/u.test(trimmed) && trimmed.length <= 16) {
      return !options.some((option) => similarPhrase(option, trimmed));
    }
    return true;
  });

  if (insertBefore < 0) {
    return `${withoutOldOptions.join("\n")}\n${optionBlock}`.trim();
  }

  const cleanedInsert = withoutOldOptions.findIndex((line) =>
    /^(?:参考答案|我的答案|正确答案|答案解析|解析|知识点)/u.test(line.trim()),
  );
  const index = cleanedInsert >= 0 ? cleanedInsert : withoutOldOptions.length;
  return [
    ...withoutOldOptions.slice(0, index),
    optionBlock,
    ...withoutOldOptions.slice(index),
  ]
    .join("\n")
    .trim();
}

function isOptionAccent(r: number, g: number, b: number): boolean {
  const teal = g > 120 && b > 110 && g - r > 25 && b - r > 15;
  const green = g > 140 && g > r + 35 && g >= b - 10;
  const red = r > 165 && r > g + 35 && r > b + 25;
  const pinkWash = r > 200 && g > 140 && g < 210 && b > 140 && b < 210 && r > g;
  return teal || green || red || pinkWash;
}

function mergeNearbyStrips(strips: OptionStrip[], gap: number): OptionStrip[] {
  if (strips.length === 0) return [];
  const merged: OptionStrip[] = [{ ...strips[0] }];

  for (const strip of strips.slice(1)) {
    const prev = merged[merged.length - 1];
    const prevBottom = prev.y + prev.height;
    if (strip.y <= prevBottom + gap) {
      const bottom = Math.max(prevBottom, strip.y + strip.height);
      prev.height = bottom - prev.y;
    } else {
      merged.push({ ...strip });
    }
  }
  return merged;
}

function cleanStripOptionText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\r\n]+/g, "")
    .replace(/^[√✓✔☑×✕✗✘vVyYxX8Oo○●■□▪▫\s|｜]+/u, "")
    .replace(/[^\u4e00-\u9fffA-Za-z0-9·]/gu, "")
    .trim();
}

function similarPhrase(left: string, right: string): boolean {
  const a = left.replace(/\s+/g, "");
  const b = right.replace(/\s+/g, "");
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  let shared = 0;
  for (const char of new Set(shorter)) {
    if (longer.includes(char)) shared += 1;
  }
  return shorter.length > 0 && shared / shorter.length >= 0.6;
}
