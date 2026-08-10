import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const templateRoot = new URL("../", import.meta.url);

test("the app shell is the wrong-question bank product", async () => {
  const [page, layout, css, component] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
    readFile(new URL("../app/components/ErrorBankApp.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(page, /<ErrorBankApp \/>/);
  assert.match(page, /title: "小群错题"/);
  assert.match(layout, /lang="zh-CN"/);
  assert.match(layout, /内部使用的移动端错题库/);
  assert.match(component, /图片导入/);
  assert.match(component, /批量导入/);
  assert.match(component, /读取并识别文档/);
  assert.match(component, /只选未重复/);
  assert.match(component, /导出 Word/);
  assert.match(component, /对比题库/);
  assert.match(component, /合成新题库/);
  assert.match(component, /编辑题目/);
  assert.match(component, /自定义注释/);
  assert.match(component, /输入原解析/);
  assert.match(component, /全量考试/);
  assert.match(component, /发现重复题/);
  assert.match(css, /--rose:/);
  assert.match(css, /--mint:/);
});

test("starter preview files and metadata are removed", async () => {
  const [page, layout, packageJson] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(page, /_sites-preview|SkeletonPreview|codex-preview/);
  assert.doesNotMatch(layout, /Starter Project|next\/font|codex-preview/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);

  await assert.rejects(access(new URL("../app/_sites-preview/SkeletonPreview.tsx", import.meta.url)));
  await assert.rejects(access(new URL("public/_sites-preview", templateRoot)));
});
