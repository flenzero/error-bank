import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importImageImportLimits() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-image-limits-"));

  try {
    const source = await readFile(new URL("../lib/imageImportLimits.ts", import.meta.url), "utf8");
    const result = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    await writeFile(join(tempDir, "imageImportLimits.cjs"), result.outputText);
    return await import(pathToFileURL(join(tempDir, "imageImportLimits.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

const KB = 1024;
const files = (...sizesInKb) => sizesInKb.map((size, index) => ({ name: `${index}.jpg`, size: size * KB }));
const names = (batches) => batches.map((batch) => batch.map((file) => file.name));

test("four normal screenshots fit one vision batch", async () => {
  const { batchFilesByLimits, MAX_VISION_OCR_BATCH_BYTES, VISION_OCR_BATCH_COUNT } =
    await importImageImportLimits();

  // Four 243KB screenshots (972KB) used to be rejected with 413 by the old 640KB batch limit.
  const batches = batchFilesByLimits(
    files(243, 243, 243, 243, 243),
    VISION_OCR_BATCH_COUNT,
    MAX_VISION_OCR_BATCH_BYTES,
  );
  assert.deepEqual(names(batches), [["0.jpg", "1.jpg", "2.jpg", "3.jpg"], ["4.jpg"]]);
});

test("batches split on bytes before count", async () => {
  const { batchFilesByLimits } = await importImageImportLimits();

  const batches = batchFilesByLimits(files(300, 300, 300, 100), 4, 640 * KB);
  assert.deepEqual(names(batches), [["0.jpg", "1.jpg"], ["2.jpg", "3.jpg"]]);
});

test("a file larger than the byte budget still gets its own batch", async () => {
  const { batchFilesByLimits } = await importImageImportLimits();

  const batches = batchFilesByLimits(files(10, 900, 10), 4, 640 * KB);
  assert.deepEqual(names(batches), [["0.jpg"], ["1.jpg"], ["2.jpg"]]);
  assert.deepEqual(batchFilesByLimits([], 4, 640 * KB), []);
});

test("every server limit admits a full vision batch of maximum-size images", async () => {
  const { MAX_IMPORT_IMAGE_BYTES, MAX_VISION_OCR_BATCH_BYTES, VISION_OCR_BATCH_COUNT } =
    await importImageImportLimits();

  assert.ok(MAX_VISION_OCR_BATCH_BYTES >= VISION_OCR_BATCH_COUNT * MAX_IMPORT_IMAGE_BYTES);
});
