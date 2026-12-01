import { Fragment } from "react";
import { parseRichText, splitCellLines, type TableBlock } from "@/lib/markdownTable";

/**
 * Question text with Markdown tables drawn as tables. Text without a table is
 * returned untouched, so existing questions render exactly as before.
 *
 * Tables are built from spans with CSS table display (plus ARIA table roles)
 * because stems sit inside <h3>, <p> and <button>, where <table> is invalid.
 */
export function RichText({ text }: { text: string }) {
  if (!text || (!text.includes("|") && !text.includes("｜"))) return <>{text}</>;
  const blocks = parseRichText(text);
  if (!blocks.some((block) => block.kind === "table")) return <>{text}</>;

  return (
    <span className="rich-text">
      {blocks.map((block, index) =>
        block.kind === "text" ? (
          <span className="rich-text-block" key={index}>
            {block.text}
          </span>
        ) : (
          <RichTable block={block} key={index} />
        ),
      )}
    </span>
  );
}

function RichTable({ block }: { block: TableBlock }) {
  return (
    <span className="rich-table-scroll">
      <span className="rich-table" role="table">
        <span className="rich-table-row rich-table-head" role="row">
          {block.header.map((cell, index) => (
            <span className="rich-table-cell" role="columnheader" key={index}>
              <CellText value={cell} />
            </span>
          ))}
        </span>
        {block.rows.map((row, rowIndex) => (
          <span className="rich-table-row" role="row" key={rowIndex}>
            {row.map((cell, index) => (
              <span className="rich-table-cell" role="cell" key={index}>
                <CellText value={cell} />
              </span>
            ))}
          </span>
        ))}
      </span>
    </span>
  );
}

function CellText({ value }: { value: string }) {
  return (
    <>
      {splitCellLines(value).map((line, index) => (
        <Fragment key={index}>
          {index > 0 ? <br /> : null}
          {line}
        </Fragment>
      ))}
    </>
  );
}
