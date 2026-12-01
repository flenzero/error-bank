import { strFromU8, unzipSync } from "fflate";
import { formatMarkdownTable, looksLikeOptionCell } from "./markdownTable";

/**
 * Zip-bomb guard. fflate allocates each entry's declared uncompressed size up
 * front, so reject oversized entries in the unzip filter, before allocation.
 * A 3MB DOCX of plain text unpacks to well under these limits.
 */
export const MAX_DOCX_XML_ENTRY_BYTES = 16 * 1024 * 1024;
export const MAX_DOCX_XML_TOTAL_BYTES = 24 * 1024 * 1024;

class DocxTooLargeError extends Error {}

export type DocumentTextPage = {
  fileName: string;
  text: string;
};

export async function extractTextFromDocuments(files: File[]): Promise<DocumentTextPage[]> {
  const pages: DocumentTextPage[] = [];

  for (const file of files) {
    const text = cleanupImportedText(await extractTextFromDocument(file));
    if (text) {
      pages.push({
        fileName: file.name,
        text,
      });
    }
  }

  if (pages.length === 0) {
    throw new Error("文档里没有读取到可导入的文字。");
  }

  return pages;
}

export async function extractTextFromDocument(file: File): Promise<string> {
  if (isPlainTextDocument(file)) {
    return file.text();
  }

  if (isDocxDocument(file)) {
    return extractDocxText(new Uint8Array(await file.arrayBuffer()));
  }

  throw new Error(`暂不支持 ${file.name} 的格式，请上传 DOCX、TXT 或 MD。`);
}

export function cleanupImportedText(text: string): string {
  return text
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isDocxDocument(file: File): boolean {
  return (
    fileExtension(file.name) === "docx" ||
    file.type ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
}

function isPlainTextDocument(file: File): boolean {
  const extension = fileExtension(file.name);
  return (
    extension === "txt" ||
    extension === "md" ||
    extension === "markdown" ||
    file.type === "text/plain" ||
    file.type === "text/markdown"
  );
}

function fileExtension(fileName: string): string {
  const match = /\.([^.]+)$/.exec(fileName.trim().toLowerCase());
  return match?.[1] ?? "";
}

function extractDocxText(bytes: Uint8Array): string {
  let files: Record<string, Uint8Array>;
  let totalBytes = 0;

  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        const wanted =
          file.name === "word/document.xml" ||
          /^word\/(?:header|footer)\d*\.xml$/.test(file.name);
        if (!wanted) return false;

        totalBytes += file.originalSize;
        if (
          file.originalSize > MAX_DOCX_XML_ENTRY_BYTES ||
          totalBytes > MAX_DOCX_XML_TOTAL_BYTES
        ) {
          throw new DocxTooLargeError();
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof DocxTooLargeError) {
      throw new Error("DOCX 解压后内容过大，已拒绝读取。请拆分文档后再导入。");
    }
    throw new Error("DOCX 文档读取失败，请确认文件没有损坏。");
  }

  const orderedFileNames = Object.keys(files).sort((left, right) => {
    if (left === "word/document.xml") return -1;
    if (right === "word/document.xml") return 1;
    return left.localeCompare(right);
  });

  const paragraphs = orderedFileNames.flatMap((fileName) =>
    extractParagraphsFromDocumentXml(strFromU8(files[fileName])),
  );

  return cleanupImportedText(paragraphs.join("\n"));
}

/** Body text in document order; each top-level <w:tbl> becomes one block. */
function extractParagraphsFromDocumentXml(xml: string): string[] {
  const blocks: string[] = [];
  let cursor = 0;
  for (const table of findTopLevelElements(xml, "w:tbl")) {
    blocks.push(...extractPlainParagraphs(xml.slice(cursor, table.start)));
    blocks.push(...tableXmlToBlocks(xml.slice(table.start, table.end)));
    cursor = table.end;
  }
  blocks.push(...extractPlainParagraphs(xml.slice(cursor)));
  return blocks;
}

type ElementSpan = { start: number; end: number };

/** Outermost <tag>…</tag> spans, so nested tables stay inside their cell. */
function findTopLevelElements(xml: string, tag: string): ElementSpan[] {
  const spans: ElementSpan[] = [];
  const tagRe = new RegExp(`<(/?)${tag}(?=[\\s>/])[^>]*?(/?)>`, "g");
  let depth = 0;
  let start = -1;

  for (const match of xml.matchAll(tagRe)) {
    const isClose = match[1] === "/";
    const isSelfClosing = match[2] === "/";
    if (isSelfClosing) continue;
    if (!isClose) {
      if (depth === 0) start = match.index;
      depth += 1;
      continue;
    }
    if (depth === 0) continue;
    depth -= 1;
    if (depth === 0 && start >= 0) {
      spans.push({ start, end: match.index + match[0].length });
      start = -1;
    }
  }

  return spans;
}

function readIntAttribute(xml: string, tag: string): number {
  const match = xml.match(new RegExp(`<${tag}\\b[^>]*\\bw:val="(\\d+)"`));
  return match ? Number(match[1]) : 0;
}

function cellProperties(cellXml: string): string {
  const firstParagraph = cellXml.search(/<w:(?:p|tbl)\b/);
  return firstParagraph >= 0 ? cellXml.slice(0, firstParagraph) : cellXml;
}

/**
 * Real data tables become a Markdown table. One-column layout tables and
 * grids of choice options ("A. 100 | B. 125") stay as plain lines, which is
 * what the question parser expects.
 */
function tableXmlToBlocks(tableXml: string): string[] {
  const grid: string[][] = [];

  for (const rowSpan of findTopLevelElements(tableXml, "w:tr")) {
    const rowXml = tableXml.slice(rowSpan.start, rowSpan.end);
    const row: string[] = [];
    const firstCell = rowXml.search(/<w:tc\b/);
    const skipBefore = readIntAttribute(firstCell >= 0 ? rowXml.slice(0, firstCell) : "", "w:gridBefore");
    for (let index = 0; index < skipBefore; index += 1) row.push("");

    for (const cellSpan of findTopLevelElements(rowXml, "w:tc")) {
      const cellXml = rowXml.slice(cellSpan.start, cellSpan.end);
      const properties = cellProperties(cellXml);
      const span = Math.max(1, readIntAttribute(properties, "w:gridSpan"));
      const vMerge = properties.match(/<w:vMerge\b([^>]*)\/?>/);
      const continuesAbove = Boolean(vMerge) && !/w:val="restart"/.test(vMerge?.[1] ?? "");
      const column = row.length;
      const text = continuesAbove
        ? (grid[grid.length - 1]?.[column] ?? "")
        : extractPlainParagraphs(cellXml).join("\n");
      row.push(text);
      for (let extra = 1; extra < span; extra += 1) row.push("");
    }

    if (row.some((cell) => cell.trim())) grid.push(row);
  }

  const columnCount = Math.max(0, ...grid.map((row) => row.filter((cell) => cell.trim()).length));
  const cells = grid.flat().filter((cell) => cell.trim());
  const optionCells = cells.filter(looksLikeOptionCell).length;
  if (columnCount < 2 || optionCells * 2 >= cells.length) {
    return cells.flatMap((cell) => cell.split("\n"));
  }

  return [formatMarkdownTable(grid)];
}

function extractPlainParagraphs(xml: string): string[] {
  const paragraphs: string[] = [];
  const paragraphMatches = xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g);

  for (const paragraphMatch of paragraphMatches) {
    const parts = paragraphMatch[0].matchAll(
      /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:(?:br|cr)\b[^>]*\/>/g,
    );
    const text = Array.from(parts)
      .map((part) => {
        if (part[1] !== undefined) return decodeXmlText(part[1]);
        if (part[0].startsWith("<w:tab")) return "\t";
        return "\n";
      })
      .join("")
      .trim();
    if (text) paragraphs.push(text);
  }

  return paragraphs;
}

function decodeXmlText(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
