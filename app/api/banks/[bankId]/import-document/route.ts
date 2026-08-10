import { getBank } from "@/lib/db";
import {
  extractTextFromDocuments,
  type DocumentTextPage,
} from "@/lib/documentImport";
import {
  IMPORT_DOCUMENT_BATCH_COUNT,
  MAX_IMPORT_DOCUMENT_BATCH_BYTES,
  MAX_IMPORT_DOCUMENT_BYTES,
} from "@/lib/documentImportLimits";
import { formatBytes } from "@/lib/imageImportLimits";

export const runtime = "edge";

type RouteContext = {
  params: Promise<{ bankId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  try {
    const { bankId } = await context.params;
    const bank = await getBank(bankId);
    if (!bank) return Response.json({ error: "题库不存在。" }, { status: 404 });

    const formData = await request.formData();
    const files = formData
      .getAll("documents")
      .filter((item): item is File => item instanceof File && item.size > 0);

    if (files.length === 0) {
      return Response.json({ error: "请先选择文档。" }, { status: 400 });
    }

    if (files.length > IMPORT_DOCUMENT_BATCH_COUNT) {
      return Response.json(
        { error: `单批最多读取 ${IMPORT_DOCUMENT_BATCH_COUNT} 个文档。` },
        { status: 400 },
      );
    }

    const oversized = files.find((file) => file.size > MAX_IMPORT_DOCUMENT_BYTES);
    if (oversized) {
      return Response.json(
        { error: `单个文档不能超过 ${formatBytes(MAX_IMPORT_DOCUMENT_BYTES)}。` },
        { status: 400 },
      );
    }

    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > MAX_IMPORT_DOCUMENT_BATCH_BYTES) {
      return Response.json(
        { error: `单批文档总大小不能超过 ${formatBytes(MAX_IMPORT_DOCUMENT_BATCH_BYTES)}。` },
        { status: 413 },
      );
    }

    const pages: DocumentTextPage[] = await extractTextFromDocuments(files);
    return Response.json({ pages });
  } catch (error) {
    return jsonError(error, 400);
  }
}

function jsonError(error: unknown, status = 500) {
  return Response.json(
    { error: error instanceof Error ? error.message : "请求失败。" },
    { status },
  );
}
