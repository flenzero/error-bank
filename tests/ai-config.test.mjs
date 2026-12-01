import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

const settingsUrl = new URL("../config/ai.settings.json", import.meta.url);

async function importAIConfig() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-ai-config-"));

  try {
    const source = (
      await readFile(new URL("../lib/aiConfig.ts", import.meta.url), "utf8")
    ).replace(
      'from "../config/ai.settings.json"',
      `from ${JSON.stringify(fileURLToPath(settingsUrl))}`,
    );
    const result = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    await writeFile(join(tempDir, "aiConfig.cjs"), result.outputText);
    return await import(pathToFileURL(join(tempDir, "aiConfig.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function collectKeys(value, keys = []) {
  if (Array.isArray(value)) value.forEach((item) => collectKeys(item, keys));
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      keys.push(key);
      collectKeys(child, keys);
    }
  }
  return keys;
}

test("server bundle never imports the gitignored secret config", async () => {
  const source = await readFile(new URL("../lib/aiConfig.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /ai\.config\.json/);
  assert.doesNotMatch(source, /ai\.config\.example\.json/);
  assert.match(source, /from "\.\.\/config\/ai\.settings\.json"/);
});

test("committed AI settings hold no API key fields", async () => {
  const settings = JSON.parse(await readFile(settingsUrl, "utf8"));
  const keys = collectKeys(settings).map((key) => key.toLowerCase());
  assert.ok(!keys.some((key) => key.includes("key") || key.includes("secret") || key.includes("token")));
  assert.ok(Array.isArray(settings.prompts.imageImport));
});

test("API keys come only from env; models and prompts from committed settings", async () => {
  const { getAIConfig } = await importAIConfig();
  const settings = JSON.parse(await readFile(settingsUrl, "utf8"));

  const empty = getAIConfig({});
  assert.equal(empty.deepseek.apiKey, "");
  assert.equal(empty.openai.apiKey, "");
  assert.equal(empty.gemini.apiKey, "");
  assert.equal(empty.deepseek.model, settings.deepseek.model);
  assert.equal(empty.prompts.imageImport, settings.prompts.imageImport.join("\n"));

  const withEnv = getAIConfig({
    DEEPSEEK_API_KEY: "  ds-test  ",
    OPENAI_API_KEY: "oa-test",
    GEMINI_API_KEY: "gm-test",
    DEEPSEEK_MODEL: "deepseek-override",
  });
  assert.equal(withEnv.deepseek.apiKey, "ds-test");
  assert.equal(withEnv.openai.apiKey, "oa-test");
  assert.equal(withEnv.gemini.apiKey, "gm-test");
  assert.equal(withEnv.deepseek.model, "deepseek-override");
});
