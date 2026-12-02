/**
 * Tables travel through import, storage, display and export as GitHub-style
 * Markdown pipe tables embedded in ordinary question text:
 *
 *   | 项目 | 金额 |
 *   | --- | --- |
 *   | 服务费 | 25 |
 *
 * Line breaks inside a cell are written as <br>. This module has no imports so
 * every layer (worker, browser, node tests) can share it.
 */

export type TextBlock = { kind: "text"; text: string };
export type TableBlock = { kind: "table"; header: string[]; rows: string[][] };
export type RichBlock = TextBlock | TableBlock;

export const CELL_LINE_BREAK = "<br>";
const CELL_LINE_BREAK_RE = /<br\s*\/?>/gi;
const TABLE_PLACEHOLDER_RE = /TABLE(\d+)/g;
const OPTION_CELL_RE = /^\s*(?:[（(]\s*[A-HＡ-Ｈa-h]\s*[）)]|[A-HＡ-Ｈa-h]\s*[.．、:：)）])/u;

export function splitCellLines(cell: string): string[] {
  return cell.split(CELL_LINE_BREAK_RE).map((line) => line.trim());
}

function normalizePipes(line: string): string {
  return line.replace(/｜/g, "|");
}

function isPipeLine(line: string): boolean {
  return normalizePipes(line).trim().startsWith("|");
}

export function isTableSeparatorLine(line: string): boolean {
  const trimmed = normalizePipes(line).trim();
  if (!trimmed.startsWith("|") || !trimmed.includes("-")) return false;
  return /^\|\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/.test(trimmed);
}

export function splitTableRow(line: string): string[] {
  let body = normalizePipes(line).trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === "\\" && body[index + 1] === "|") {
      current += "|";
      index += 1;
      continue;
    }
    if (char === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function isTableRowLine(line: string): boolean {
  return isPipeLine(line) && !isTableSeparatorLine(line) && splitTableRow(line).length >= 2;
}

/** A run of pipe lines is a table when it has a header + separator, or 2+ rows. */
function tableFromLines(lines: string[]): TableBlock | null {
  if (lines.length < 2) return null;
  const hasSeparator = isTableSeparatorLine(lines[1]);
  const rowLines = lines.filter((line) => !isTableSeparatorLine(line));
  if (rowLines.length === 0) return null;
  if (!hasSeparator && rowLines.length < 2) return null;
  if (!rowLines.every(isTableRowLine)) return null;

  const rows = rowLines.map(splitTableRow);
  const columnCount = Math.max(...rows.map((row) => row.length));
  const padded = rows.map((row) => [
    ...row,
    ...Array.from({ length: columnCount - row.length }, () => ""),
  ]);
  return { kind: "table", header: padded[0], rows: padded.slice(1) };
}

/**
 * Split a run of pipe lines where a new table starts: a row followed by its
 * own separator, or a row repeating the header. Vision OCR and the AI write
 * same-header tables back to back without a blank line, which would otherwise
 * read as one table with the repeated headers as body rows.
 */
function splitTableRuns(lines: string[]): string[][] {
  const runs: string[][] = [];
  let current: string[] = [];
  let headerKey = "";
  const rowKey = (line: string) => splitTableRow(line).join("\u0000");

  lines.forEach((line, index) => {
    const startsNewTable =
      current.length >= 2 &&
      !isTableSeparatorLine(line) &&
      (isTableSeparatorLine(lines[index + 1] ?? "") ||
        (headerKey.replace(/\u0000/g, "").trim() !== "" && rowKey(line) === headerKey));
    if (startsNewTable) {
      runs.push(current);
      current = [];
    }
    if (current.length === 0) headerKey = isTableSeparatorLine(line) ? "" : rowKey(line);
    current.push(line);
  });

  if (current.length > 0) runs.push(current);
  return runs;
}

/** Split text into plain-text blocks and Markdown table blocks, in order. */
export function parseRichText(text: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let textLines: string[] = [];

  const flushText = () => {
    const joined = textLines.join("\n").replace(/^\n+|\n+$/g, "");
    if (joined.trim()) blocks.push({ kind: "text", text: joined });
    textLines = [];
  };

  let index = 0;
  while (index < lines.length) {
    if (!isPipeLine(lines[index])) {
      textLines.push(lines[index]);
      index += 1;
      continue;
    }

    const start = index;
    while (index < lines.length && isPipeLine(lines[index])) index += 1;
    for (const run of splitTableRuns(lines.slice(start, index))) {
      const table = tableFromLines(run);
      if (table) {
        flushText();
        blocks.push(table);
      } else {
        textLines.push(...run);
      }
    }
  }

  flushText();
  return blocks;
}

export function hasMarkdownTable(text: string): boolean {
  if (!text.includes("|") && !text.includes("｜")) return false;
  return parseRichText(text).some((block) => block.kind === "table");
}

function escapeCell(cell: string): string {
  return cell
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(CELL_LINE_BREAK)
    .replace(/\|/g, "\\|");
}

/** Render rows as a canonical Markdown table; the first row is the header. */
export function formatMarkdownTable(rows: string[][]): string {
  const nonEmpty = rows.filter((row) => row.some((cell) => cell.trim()));
  if (nonEmpty.length === 0) return "";
  const columnCount = Math.max(...nonEmpty.map((row) => row.length));
  const line = (row: string[]) =>
    `| ${Array.from({ length: columnCount }, (_, index) => escapeCell(row[index] ?? "")).join(" | ")} |`;
  return [
    line(nonEmpty[0]),
    `| ${Array.from({ length: columnCount }, () => "---").join(" | ")} |`,
    ...nonEmpty.slice(1).map(line),
  ].join("\n");
}

export function formatTableBlock(block: TableBlock): string {
  return formatMarkdownTable([block.header, ...block.rows]);
}

/**
 * Swap each Markdown table for a private-use placeholder line so line-based
 * cleanup rules cannot drop or rewrite table rows. Tables come back in
 * canonical form (separator row added when the source lacked one).
 */
export function protectTables(text: string): { text: string; tables: string[] } {
  const tables: string[] = [];
  const parts = parseRichText(text).map((block) => {
    if (block.kind === "text") return block.text;
    tables.push(formatTableBlock(block));
    return `TABLE${tables.length - 1}`;
  });
  return { text: parts.join("\n"), tables };
}

export function restoreTables(text: string, tables: string[]): string {
  if (tables.length === 0) return text;
  const restored = new Set<number>();
  const result = text.replace(TABLE_PLACEHOLDER_RE, (_, index: string) => {
    const table = tables[Number(index)];
    if (table === undefined) return "";
    restored.add(Number(index));
    return table;
  });
  const missing = tables.filter((_, index) => !restored.has(index));
  return missing.length > 0 ? [result, ...missing].join("\n") : result;
}

export function looksLikeOptionCell(cell: string): boolean {
  return OPTION_CELL_RE.test(cell);
}

/** "借：股本" / "贷:长期股权投资" — a line of an accounting journal entry. */
export function looksLikeJournalEntryCell(cell: string): boolean {
  return /^\s*[借贷]\s*[:：]/u.test(cell);
}

/**
 * Text pasted from Word/Excel arrives tab-separated. Two or more consecutive
 * lines with 2+ tab cells become a Markdown table, unless the cells are
 * tab-aligned choice options such as "A. 100\tB. 125".
 */
export function convertTabSeparatedTables(text: string): string {
  if (!text.includes("\t")) return text;
  const lines = text.split("\n");
  const output: string[] = [];
  let index = 0;

  const tabCells = (line: string): string[] | null => {
    if (!line.includes("\t") || isPipeLine(line)) return null;
    const cells = line.split("\t").map((cell) => cell.trim());
    while (cells.length > 0 && !cells[cells.length - 1]) cells.pop();
    return cells.filter(Boolean).length >= 2 ? cells : null;
  };

  while (index < lines.length) {
    const first = tabCells(lines[index]);
    if (!first) {
      output.push(lines[index]);
      index += 1;
      continue;
    }

    // Collect the run of tab rows, then keep option rows ("A. 100\tB. 200")
    // as plain lines and turn each stretch of 2+ other rows into a table.
    const run: Array<{ line: string; cells: string[]; isOptions: boolean }> = [];
    while (index < lines.length) {
      const cells = tabCells(lines[index]);
      if (!cells) break;
      const filled = cells.filter(Boolean);
      const optionCount = filled.filter(looksLikeOptionCell).length;
      run.push({ line: lines[index], cells, isOptions: optionCount * 2 >= filled.length });
      index += 1;
    }

    // Journal entries ("借：股本\t20 000" … "贷：长期股权投资\t34 000") line
    // their amounts up with tabs but are not tables.
    if (run.some((row) => row.cells.some(looksLikeJournalEntryCell))) {
      output.push(...run.map((row) => row.line));
      continue;
    }

    let cursor = 0;
    while (cursor < run.length) {
      if (run[cursor].isOptions) {
        output.push(run[cursor].line);
        cursor += 1;
        continue;
      }
      const stretchStart = cursor;
      while (cursor < run.length && !run[cursor].isOptions) cursor += 1;
      const stretch = run.slice(stretchStart, cursor);
      if (stretch.length >= 2) {
        output.push(formatMarkdownTable(stretch.map((row) => row.cells)));
      } else {
        output.push(...stretch.map((row) => row.line));
      }
    }
  }

  return output.join("\n");
}
