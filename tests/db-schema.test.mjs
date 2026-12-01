import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

// lib/db.ts plus its runtime imports, transpiled into one flat temp dir.
const MODULES = [
  "db/schema.ts",
  "lib/types.ts",
  "lib/text.ts",
  "lib/bankCompare.ts",
  "lib/questionNormalize.ts",
  "lib/essay.ts",
  "lib/db.ts",
];

async function importDbWithFakeEnv() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-db-"));

  try {
    await writeFile(join(tempDir, "cloudflare-workers.cjs"), "exports.env = {};\n");
    for (const modulePath of MODULES) {
      const source = (await readFile(new URL(`../${modulePath}`, import.meta.url), "utf8"))
        .replace('from "cloudflare:workers"', 'from "./cloudflare-workers.cjs"')
        .replace(/from "(?:\.\.?\/)+(?:db\/|lib\/)?([A-Za-z]+)"/g, 'from "./$1.cjs"');
      const result = ts.transpileModule(source, {
        compilerOptions: {
          esModuleInterop: true,
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      });
      await writeFile(join(tempDir, `${basename(modulePath, ".ts")}.cjs`), result.outputText);
    }

    const workers = await import(pathToFileURL(join(tempDir, "cloudflare-workers.cjs")).href);
    const db = await import(pathToFileURL(join(tempDir, "db.cjs")).href);
    return { db, workersEnv: workers.default?.env ?? workers.env };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function fakeD1({ failBatches }) {
  let batchCalls = 0;
  const statement = {
    bind() {
      return statement;
    },
    async all() {
      return { results: [{ name: "note" }, { name: "ai_explanation" }, { name: "ai_evidence" }] };
    },
  };

  return {
    get batchCalls() {
      return batchCalls;
    },
    prepare() {
      return statement;
    },
    async batch() {
      batchCalls += 1;
      if (batchCalls <= failBatches) throw new Error("D1 temporarily unavailable");
      return [];
    },
  };
}

test("ensureSchema retries after a failed init instead of caching the rejection", async () => {
  const { db, workersEnv } = await importDbWithFakeEnv();
  const d1 = fakeD1({ failBatches: 1 });
  workersEnv.DB = d1;

  await assert.rejects(db.ensureSchema(), /D1 temporarily unavailable/);
  await db.ensureSchema();
  assert.equal(d1.batchCalls, 2, "second call must retry the schema batch");

  await db.ensureSchema();
  assert.equal(d1.batchCalls, 2, "success stays cached");
});
