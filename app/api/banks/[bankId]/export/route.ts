import { getBank, listQuestions } from "@/lib/db";
import { buildBankExportDocx, exportFileName } from "@/lib/docxExport";

export const runtime = "edge";

type RouteContext = {
  params: Promise<{ bankId: string }>;
};

export async function GET(_: Request, context: RouteContext) {
  try {
    const { bankId } = await context.params;
    const bank = await getBank(bankId);
    if (!bank) {
      return Response.json({ error: "题库不存在。" }, { status: 404 });
    }

    const questions = await listQuestions(bankId);
    const fileName = exportFileName(bank.name);
    const docx = buildBankExportDocx(bank, questions);
    const body = new ArrayBuffer(docx.byteLength);
    new Uint8Array(body).set(docx);

    return new Response(body, {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="wrong-question-bank.docx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "导出失败。" },
      { status: 500 },
    );
  }
}
