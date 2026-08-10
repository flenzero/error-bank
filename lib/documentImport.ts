import { strFromU8, unzipSync } from "fflate";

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

  try {
    files = unzipSync(bytes, {
      filter: (file) =>
        file.name === "word/document.xml" ||
        /^word\/(?:header|footer)\d*\.xml$/.test(file.name),
    });
  } catch {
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

function extractParagraphsFromDocumentXml(xml: string): string[] {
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
