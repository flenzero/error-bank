import {
  formatMarkdownTable,
  looksLikeJournalEntryCell,
  looksLikeOptionCell,
} from "./markdownTable";

/** One recognized text box, as returned per line by ppu-paddle-ocr. */
export type OcrTextItem = {
  text: string;
  box: { x: number; y: number; width: number; height: number };
};

type Column = { left: number; right: number };

const MARK_OR_LETTER_CELL_RE =
  /^[A-HＡ-Ｈ√✓✔☑ⅤⅴvVyYＶ×✕✗✘ｘxXＸ80Oo○●■□▪▫]?\s*[.．、:：)）]?$/u;
const QUIZ_SECTION_CELL_RE = /参考答案|我的答案|正确答案|答案解析|^解析$/u;

/**
 * Rebuild page text from OCR lines, turning runs of multi-box lines whose
 * boxes line up in columns into a Markdown table. Everything else is joined
 * the way ppu-paddle-ocr joins it (boxes by space, lines by newline).
 */
export function ocrLinesToText(lines: OcrTextItem[][]): string {
  const cleanLines = lines.map((items) =>
    items
      .map((item) => ({ ...item, text: item.text.trim() }))
      .filter((item) => item.text),
  );
  const output: string[] = [];
  let index = 0;

  while (index < cleanLines.length) {
    if (cleanLines[index].length < 2) {
      output.push(joinLine(cleanLines[index]));
      index += 1;
      continue;
    }

    const start = index;
    while (index < cleanLines.length && cleanLines[index].length >= 2) index += 1;
    const run = cleanLines.slice(start, index);
    const table = buildTable(run);
    if (table) {
      output.push(formatMarkdownTable(table));
    } else {
      output.push(...run.map(joinLine));
    }
  }

  return output.join("\n");
}

function joinLine(items: OcrTextItem[]): string {
  return items.map((item) => item.text).join(" ");
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Columns are the x-ranges left after merging overlapping boxes from all rows. */
function findColumns(items: OcrTextItem[], tolerance: number): Column[] {
  const ranges = items
    .map((item) => ({ left: item.box.x, right: item.box.x + item.box.width }))
    .sort((left, right) => left.left - right.left);
  const columns: Column[] = [];
  for (const range of ranges) {
    const last = columns[columns.length - 1];
    if (last && range.left <= last.right + tolerance) {
      last.right = Math.max(last.right, range.right);
    } else {
      columns.push({ ...range });
    }
  }
  return columns;
}

function buildTable(rows: OcrTextItem[][]): string[][] | null {
  const items = rows.flat();
  const tolerance = median(items.map((item) => item.box.height)) * 0.4;
  const columns = findColumns(items, tolerance);
  const columnCount = columns.length;

  if (columnCount < 2 || columnCount > 10) return null;
  if (rows.length < 3 && !(rows.length >= 2 && columnCount >= 3)) return null;

  const grid = rows.map((row) => {
    const cells = Array.from({ length: columnCount }, () => [] as string[]);
    for (const item of row) {
      const center = item.box.x + item.box.width / 2;
      const column = columns.findIndex(
        (candidate) => center >= candidate.left - tolerance && center <= candidate.right + tolerance,
      );
      cells[Math.max(0, column)].push(item.text);
    }
    return cells.map((parts) => parts.join(" "));
  });

  const filled = grid.flat().filter(Boolean);
  if (filled.length < grid.length * columnCount * 0.6) return null;
  if (grid.filter((row) => row.filter(Boolean).length >= 2).length < grid.length * 0.75) return null;

  // Quiz screenshots: "√ | 盈利能力" option rows, "A. 甲 | B. 乙" option grids,
  // "参考答案 | 我的答案" strips and "借：股本  20 000" journal entries are not tables.
  if (grid.every((row) => MARK_OR_LETTER_CELL_RE.test(row[0]))) return null;
  if (filled.filter(looksLikeOptionCell).length * 2 >= filled.length) return null;
  if (filled.some((cell) => QUIZ_SECTION_CELL_RE.test(cell))) return null;
  if (filled.some(looksLikeJournalEntryCell)) return null;

  return grid;
}
