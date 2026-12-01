import { hasMarkdownTable, parseRichText, splitCellLines, type TableBlock } from "./markdownTable";
import { QUESTION_TYPE_LABEL, QUESTION_TYPES, type Bank, type Question } from "./types";

type ParagraphOptions = {
  align?: "center" | "left";
  before?: number;
  after?: number;
  size?: number;
  color?: string;
  bold?: boolean;
};

type ZipFile = {
  name: string;
  data: Uint8Array;
};

const encoder = new TextEncoder();
const FONT_FAMILY = "PingFang SC";
const DIVIDER = "──────────────────────────────────────────────────";
// A4 width (11906) minus the 1020 left and right page margins, in twips.
const CONTENT_WIDTH_TWIPS = 9866;

export function buildBankExportDocx(bank: Bank, questions: Question[]): Uint8Array {
  const now = new Date();
  const createdAt = formatDate(now);
  const sortedQuestions = [...questions].sort((left, right) => {
    const categoryOrder = left.category.localeCompare(right.category, "zh-CN");
    if (categoryOrder !== 0) return categoryOrder;
    const typeOrder = QUESTION_TYPES.indexOf(left.type) - QUESTION_TYPES.indexOf(right.type);
    if (typeOrder !== 0) return typeOrder;
    return left.createdAt.localeCompare(right.createdAt);
  });

  const body: string[] = [];
  body.push(
    paragraph(`📝 ${bank.name} · 错题整理（按分类）`, {
      align: "center",
      before: 240,
      after: 120,
      size: 52,
      color: "17365D",
      bold: true,
    }),
  );
  body.push(
    paragraph(`${formatCounts(bank.counts)} | ${createdAt}`, {
      align: "center",
      after: 240,
      size: 19,
      color: "999999",
    }),
  );

  body.push(
    paragraph("📑 分类总览（按知识点分类）", {
      before: 240,
      after: 120,
      size: 28,
      color: "365F91",
      bold: true,
    }),
  );

  const categoryGroups = groupByCategory(sortedQuestions);
  for (const group of categoryGroups) {
    body.push(paragraph(formatCategoryOverview(group.category, group.questions), { size: 20 }));
  }

  body.push(
    paragraph("⚠️ 说明：本文件由小群错题导出，保留题库原解析和自定义注释；如题目已生成 AI 解析，则另列 AI解析 与依据来源。", {
      size: 16,
      color: "999999",
    }),
  );

  for (const group of categoryGroups) {
    body.push(
      paragraph(`━━━ ${group.category} ━━━`, {
        before: 240,
        after: 120,
        size: 28,
        color: "365F91",
        bold: true,
      }),
    );
    body.push(
      paragraph(`涵盖：${formatQuestionTypeSummary(group.questions)}`, {
        size: 18,
        color: "666666",
      }),
    );

    for (const type of QUESTION_TYPES) {
      const typedQuestions = group.questions.filter((question) => question.type === type);
      if (typedQuestions.length === 0) continue;

      body.push(
        paragraph(`📋 ${QUESTION_TYPE_LABEL[type]}题（${typedQuestions.length}道）`, {
          before: 160,
          after: 80,
          size: 22,
          color: "365F91",
          bold: true,
        }),
      );

      typedQuestions.forEach((question, index) => {
        body.push(
          paragraph(`📌 ${QUESTION_TYPE_LABEL[type]}第${index + 1}题`, {
            before: 120,
            after: 40,
            size: 21,
            color: "2E75B6",
            bold: true,
          }),
        );
        body.push(paragraph(`[${question.category || "未分类"}]`, { size: 20 }));
        body.push(...richBlocks(question.stem, { size: 20 }));
        for (const option of question.options) {
          body.push(paragraph(`${option.id}. ${option.text}`, { size: 20 }));
        }
        const answerText = formatAnswer(question);
        if (hasMarkdownTable(answerText)) {
          body.push(paragraph("✅ 正确答案：", { size: 21, color: "008000", bold: true }));
          body.push(...richBlocks(answerText, { size: 20 }));
        } else {
          body.push(
            paragraph(`✅ 正确答案：${answerText}`, {
              size: 21,
              color: "008000",
              bold: true,
            }),
          );
        }
        body.push(paragraph("📖 原解析", { size: 20, color: "800000", bold: true }));
        body.push(...richBlocks(question.explanation || "暂无原解析", { size: 20 }));

        const noteLines = splitLines(question.note);
        const aiExplanationLines = splitLines(question.aiExplanation);
        const aiEvidenceLines = splitLines(question.aiEvidence);

        if (noteLines.length > 0) {
          body.push(paragraph("🗒️ 自定义注释", { size: 20, color: "C55A11", bold: true }));
          body.push(...richBlocks(question.note, { size: 20 }));
        }

        if (aiExplanationLines.length > 0) {
          body.push(paragraph("🤖 AI解析", { size: 20, color: "8064A2", bold: true }));
          body.push(...richBlocks(question.aiExplanation, { size: 20 }));
          if (aiEvidenceLines.length > 0) {
            body.push(paragraph("🔎 依据来源", { size: 18, color: "666666", bold: true }));
            for (const line of aiEvidenceLines) {
              body.push(paragraph(line, { size: 18, color: "666666" }));
            }
          }
        }

        body.push(paragraph(DIVIDER, { size: 16, color: "CCCCCC", before: 40, after: 40 }));
      });
    }
  }

  return createZip([
    textFile("[Content_Types].xml", contentTypesXml()),
    textFile("_rels/.rels", rootRelsXml()),
    textFile("docProps/core.xml", coreXml(bank.name, now)),
    textFile("docProps/app.xml", appXml()),
    textFile("word/document.xml", documentXml(body.join(""))),
    textFile("word/styles.xml", stylesXml()),
    textFile("word/settings.xml", settingsXml()),
  ]);
}

export function exportFileName(bankName: string): string {
  const cleanName = bankName.replace(/[\\/:*?"<>|]/g, "").trim() || "错题库";
  return cleanName.includes("错题") ? `${cleanName}.docx` : `${cleanName}错题整理.docx`;
}

function groupByCategory(questions: Question[]) {
  const groups = new Map<string, Question[]>();
  for (const question of questions) {
    const category = question.category || "未分类";
    groups.set(category, [...(groups.get(category) ?? []), question]);
  }
  return Array.from(groups.entries()).map(([category, groupQuestions]) => ({
    category,
    questions: groupQuestions,
  }));
}

function formatCategoryOverview(category: string, questions: Question[]): string {
  return `${category}（${formatQuestionTypeSummary(questions)}）`;
}

function formatQuestionTypeSummary(questions: Question[]): string {
  return QUESTION_TYPES.map((type) => {
    const count = questions.filter((question) => question.type === type).length;
    return count > 0 ? `${QUESTION_TYPE_LABEL[type]}${count}` : "";
  })
    .filter(Boolean)
    .join("/");
}

function formatCounts(counts: Bank["counts"]): string {
  return QUESTION_TYPES.map((type) => `${QUESTION_TYPE_LABEL[type]}${counts[type]}道`).join(" · ");
}

function formatAnswer(question: Question): string {
  if (question.answer.length === 0) return "未填写";
  return question.type === "essay" ? question.answer[0] : question.answer.join(",");
}

function splitLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Text lines become paragraphs; Markdown tables become real Word tables. */
function richBlocks(text: string, options: ParagraphOptions = {}): string[] {
  if (!hasMarkdownTable(text)) {
    return splitLines(text).map((line) => paragraph(line, options));
  }
  return parseRichText(text).flatMap((block) =>
    block.kind === "text"
      ? splitLines(block.text).map((line) => paragraph(line, options))
      : [tableXml(block, options.size ?? 20), paragraph("", { size: 8, after: 60 })],
  );
}

function tableXml(block: TableBlock, size: number): string {
  const columnCount = Math.max(1, block.header.length, ...block.rows.map((row) => row.length));
  const columnWidth = Math.floor(CONTENT_WIDTH_TWIPS / columnCount);
  const border = (side: string) =>
    `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
  const cell = (value: string, header: boolean) =>
    [
      "<w:tc>",
      `<w:tcPr><w:tcW w:w="${columnWidth}" w:type="dxa"/>`,
      header ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>' : "",
      "</w:tcPr>",
      ...splitCellLines(value).map((line) => paragraph(line, { size, bold: header })),
      "</w:tc>",
    ].join("");
  const row = (cells: string[], header: boolean) =>
    [
      "<w:tr>",
      header ? "<w:trPr><w:tblHeader/></w:trPr>" : "",
      ...Array.from({ length: columnCount }, (_, index) => cell(cells[index] ?? "", header)),
      "</w:tr>",
    ].join("");

  return [
    "<w:tbl>",
    "<w:tblPr>",
    `<w:tblW w:w="${columnWidth * columnCount}" w:type="dxa"/>`,
    `<w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders>`,
    '<w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar>',
    "</w:tblPr>",
    `<w:tblGrid>${Array.from({ length: columnCount }, () => `<w:gridCol w:w="${columnWidth}"/>`).join("")}</w:tblGrid>`,
    row(block.header, true),
    ...block.rows.map((cells) => row(cells, false)),
    "</w:tbl>",
  ].join("");
}

function paragraph(text: string, options: ParagraphOptions = {}): string {
  const align = options.align === "center" ? '<w:jc w:val="center"/>' : "";
  const bold = options.bold ? "<w:b/>" : '<w:b w:val="0"/>';
  return [
    "<w:p>",
    "<w:pPr>",
    `<w:spacing w:before="${options.before ?? 0}" w:after="${options.after ?? 0}"/>`,
    align,
    "</w:pPr>",
    "<w:r>",
    "<w:rPr>",
    `<w:rFonts w:ascii="${FONT_FAMILY}" w:hAnsi="${FONT_FAMILY}" w:eastAsia="${FONT_FAMILY}"/>`,
    bold,
    options.color ? `<w:color w:val="${options.color}"/>` : "",
    `<w:sz w:val="${options.size ?? 20}"/>`,
    "</w:rPr>",
    `<w:t xml:space="preserve">${escapeXml(text)}</w:t>`,
    "</w:r>",
    "</w:p>",
  ].join("");
}

function documentXml(body: string): string {
  return xmlHeader(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <w:body>
        ${body}
        <w:sectPr>
          <w:pgSz w:w="11906" w:h="16838"/>
          <w:pgMar w:top="850" w:right="1020" w:bottom="850" w:left="1020" w:header="720" w:footer="720" w:gutter="0"/>
        </w:sectPr>
      </w:body>
    </w:document>`,
  );
}

function stylesXml(): string {
  return xmlHeader(
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:docDefaults>
        <w:rPrDefault>
          <w:rPr>
            <w:rFonts w:ascii="${FONT_FAMILY}" w:hAnsi="${FONT_FAMILY}" w:eastAsia="${FONT_FAMILY}"/>
            <w:sz w:val="20"/>
          </w:rPr>
        </w:rPrDefault>
        <w:pPrDefault>
          <w:pPr>
            <w:spacing w:line="300" w:lineRule="auto"/>
          </w:pPr>
        </w:pPrDefault>
      </w:docDefaults>
      <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
        <w:name w:val="Normal"/>
        <w:qFormat/>
      </w:style>
    </w:styles>`,
  );
}

function settingsXml(): string {
  return xmlHeader(
    `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:defaultTabStop w:val="420"/>
      <w:characterSpacingControl w:val="doNotCompress"/>
    </w:settings>`,
  );
}

function contentTypesXml(): string {
  return xmlHeader(
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
      <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
      <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
      <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
    </Types>`,
  );
}

function rootRelsXml(): string {
  return xmlHeader(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
      <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
    </Relationships>`,
  );
}

function coreXml(title: string, now: Date): string {
  const date = now.toISOString();
  return xmlHeader(
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <dc:title>${escapeXml(title)}错题整理</dc:title>
      <dc:creator>小群错题</dc:creator>
      <cp:lastModifiedBy>小群错题</cp:lastModifiedBy>
      <dcterms:created xsi:type="dcterms:W3CDTF">${date}</dcterms:created>
      <dcterms:modified xsi:type="dcterms:W3CDTF">${date}</dcterms:modified>
    </cp:coreProperties>`,
  );
}

function appXml(): string {
  return xmlHeader(
    `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
      <Application>小群错题</Application>
      <DocSecurity>0</DocSecurity>
      <ScaleCrop>false</ScaleCrop>
    </Properties>`,
  );
}

function xmlHeader(content: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${content}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function textFile(name: string, content: string): ZipFile {
  return { name, data: encoder.encode(content) };
}

function createZip(files: ZipFile[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const localHeader = new Uint8Array(30);
    const localView = new DataView(localHeader.buffer);
    writeUint32(localView, 0, 0x04034b50);
    writeUint16(localView, 4, 20);
    writeUint16(localView, 6, 0x0800);
    writeUint16(localView, 8, 0);
    writeUint16(localView, 10, 0);
    writeUint16(localView, 12, 0);
    writeUint32(localView, 14, crc);
    writeUint32(localView, 18, file.data.length);
    writeUint32(localView, 22, file.data.length);
    writeUint16(localView, 26, name.length);
    writeUint16(localView, 28, 0);
    localParts.push(localHeader, name, file.data);

    const centralHeader = new Uint8Array(46);
    const centralView = new DataView(centralHeader.buffer);
    writeUint32(centralView, 0, 0x02014b50);
    writeUint16(centralView, 4, 20);
    writeUint16(centralView, 6, 20);
    writeUint16(centralView, 8, 0x0800);
    writeUint16(centralView, 10, 0);
    writeUint16(centralView, 12, 0);
    writeUint16(centralView, 14, 0);
    writeUint32(centralView, 16, crc);
    writeUint32(centralView, 20, file.data.length);
    writeUint32(centralView, 24, file.data.length);
    writeUint16(centralView, 28, name.length);
    writeUint16(centralView, 30, 0);
    writeUint16(centralView, 32, 0);
    writeUint16(centralView, 34, 0);
    writeUint16(centralView, 36, 0);
    writeUint32(centralView, 38, 0);
    writeUint32(centralView, 42, offset);
    centralParts.push(centralHeader, name);

    offset += localHeader.length + name.length + file.data.length;
  }

  const centralSize = totalLength(centralParts);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  writeUint32(endView, 0, 0x06054b50);
  writeUint16(endView, 8, files.length);
  writeUint16(endView, 10, files.length);
  writeUint32(endView, 12, centralSize);
  writeUint32(endView, 16, offset);

  return concat([...localParts, ...centralParts, end]);
}

const crcTable = new Uint32Array(256).map((_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(totalLength(parts));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function totalLength(parts: Uint8Array[]): number {
  return parts.reduce((sum, part) => sum + part.length, 0);
}

function writeUint16(view: DataView, offset: number, value: number) {
  view.setUint16(offset, value, true);
}

function writeUint32(view: DataView, offset: number, value: number) {
  view.setUint32(offset, value >>> 0, true);
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}
