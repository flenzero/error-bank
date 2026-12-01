import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

const PASSCODE = "correct horse battery staple";
const NOW = Date.UTC(2026, 11, 1);

async function importAccessGate() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-access-gate-"));

  try {
    await transpileLibModule("requestGuards", tempDir);
    await transpileLibModule("accessGate", tempDir, (source) =>
      source.replace('from "./requestGuards"', 'from "./requestGuards.cjs"'),
    );
    return await import(pathToFileURL(join(tempDir, "accessGate.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function transpileLibModule(name, tempDir, transform = (source) => source) {
  const source = transform(
    await readFile(new URL(`../lib/${name}.ts`, import.meta.url), "utf8"),
  );
  const result = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  await writeFile(join(tempDir, `${name}.cjs`), result.outputText);
}

function apiRequest(path, init = {}) {
  return new Request(`https://bank.example.test${path}`, init);
}

function loginRequest(passcode, init = {}) {
  return apiRequest("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode }),
    ...init,
  });
}

function cookieValue(setCookie) {
  return setCookie.split(";")[0];
}

test("gate is off when APP_PASSCODE is unset", async () => {
  const { handleApiAccess } = await importAccessGate();

  for (const passcode of [undefined, "", "   "]) {
    assert.equal(await handleApiAccess(apiRequest("/api/banks"), passcode, NOW), null);
    assert.equal(
      await handleApiAccess(apiRequest("/api/banks/1", { method: "DELETE" }), passcode, NOW),
      null,
    );
  }

  const status = await handleApiAccess(apiRequest("/api/auth/status"), undefined, NOW);
  assert.deepEqual(await status.json(), { required: false, authenticated: true });
});

test("gate blocks /api/* without a session and ignores non-API paths", async () => {
  const { handleApiAccess, AUTH_REQUIRED_CODE } = await importAccessGate();

  assert.equal(await handleApiAccess(apiRequest("/"), PASSCODE, NOW), null);
  assert.equal(await handleApiAccess(apiRequest("/favicon.svg"), PASSCODE, NOW), null);
  assert.equal(await handleApiAccess(apiRequest("/apidocs"), PASSCODE, NOW), null);

  const denied = await handleApiAccess(
    apiRequest("/api/banks/abc", { method: "DELETE" }),
    PASSCODE,
    NOW,
  );
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).code, AUTH_REQUIRED_CODE);
  assert.equal(denied.headers.get("cache-control"), "no-store");

  const status = await handleApiAccess(apiRequest("/api/auth/status"), PASSCODE, NOW);
  assert.deepEqual(await status.json(), { required: true, authenticated: false });
});

test("gate also covers path spellings the router normalises to /api", async () => {
  const { handleApiAccess, isApiPath } = await importAccessGate();

  for (const path of [
    "/api",
    "/api/",
    "/api/banks",
    "//api/banks",
    "/%61pi/banks",
    "/%61%70%69/banks",
    "/API/banks",
    "/api%2Fbanks",
  ]) {
    assert.equal(isApiPath(new URL(`https://x.test${path}`).pathname), true, path);
    const response = await handleApiAccess(apiRequest(path), PASSCODE, NOW);
    assert.equal(response?.status, 401, path);
  }
});

test("login rejects a wrong passcode and non-JSON bodies", async () => {
  const { handleApiAccess } = await importAccessGate();

  const wrong = await handleApiAccess(loginRequest("nope"), PASSCODE, NOW);
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get("set-cookie"), null);

  const empty = await handleApiAccess(loginRequest(""), PASSCODE, NOW);
  assert.equal(empty.status, 401);

  const form = await handleApiAccess(
    apiRequest("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `passcode=${encodeURIComponent(PASSCODE)}`,
    }),
    PASSCODE,
    NOW,
  );
  assert.equal(form.status, 415);
  assert.equal(form.headers.get("set-cookie"), null);

  const get = await handleApiAccess(apiRequest("/api/auth/login"), PASSCODE, NOW);
  assert.equal(get.status, 405);
});

test("login sets a hardened session cookie that unlocks /api/*", async () => {
  const { handleApiAccess, AUTH_COOKIE_NAME, AUTH_SESSION_TTL_SECONDS } =
    await importAccessGate();

  const login = await handleApiAccess(loginRequest(`  ${PASSCODE} `), PASSCODE, NOW);
  assert.equal(login.status, 200);
  const setCookie = login.headers.get("set-cookie");
  assert.match(setCookie, new RegExp(`^${AUTH_COOKIE_NAME}=\\d+\\.[A-Za-z0-9_-]{43};`));
  assert.match(setCookie, /; HttpOnly/);
  assert.match(setCookie, /; SameSite=Strict/);
  assert.match(setCookie, /; Secure/);
  assert.match(setCookie, /; Path=\/api(;|$)/);
  assert.match(setCookie, new RegExp(`; Max-Age=${AUTH_SESSION_TTL_SECONDS}`));
  assert.doesNotMatch(setCookie, new RegExp(PASSCODE));

  const cookie = cookieValue(setCookie);
  const allowed = await handleApiAccess(
    apiRequest("/api/banks", { headers: { Cookie: `other=1; ${cookie}` } }),
    PASSCODE,
    NOW + 1000,
  );
  assert.equal(allowed, null);

  const status = await handleApiAccess(
    apiRequest("/api/auth/status", { headers: { Cookie: cookie } }),
    PASSCODE,
    NOW,
  );
  assert.deepEqual(await status.json(), { required: true, authenticated: true });
});

test("session cookie omits Secure on plain http (local dev)", async () => {
  const { handleApiAccess } = await importAccessGate();
  const login = await handleApiAccess(
    new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: PASSCODE }),
    }),
    PASSCODE,
    NOW,
  );
  assert.equal(login.status, 200);
  assert.doesNotMatch(login.headers.get("set-cookie"), /Secure/);
});

test("expired, tampered, or old-passcode sessions are rejected", async () => {
  const {
    handleApiAccess,
    createSessionToken,
    verifySessionToken,
    AUTH_COOKIE_NAME,
    AUTH_SESSION_TTL_SECONDS,
  } = await importAccessGate();

  const token = await createSessionToken(PASSCODE, NOW);
  assert.equal(await verifySessionToken(token, PASSCODE, NOW), true);
  assert.equal(
    await verifySessionToken(token, PASSCODE, NOW + AUTH_SESSION_TTL_SECONDS * 1000 + 1),
    false,
  );
  assert.equal(await verifySessionToken(token, "rotated passcode", NOW), false);

  const [expiry, signature] = token.split(".");
  const flipped = `${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`;
  assert.equal(await verifySessionToken(`${expiry}.${flipped}`, PASSCODE, NOW), false);
  assert.equal(
    await verifySessionToken(`${Number(expiry) + 999999}.${signature}`, PASSCODE, NOW),
    false,
  );
  assert.equal(await verifySessionToken("garbage", PASSCODE, NOW), false);

  const denied = await handleApiAccess(
    apiRequest("/api/banks", { headers: { Cookie: `${AUTH_COOKIE_NAME}=${expiry}.${flipped}` } }),
    PASSCODE,
    NOW,
  );
  assert.equal(denied.status, 401);
});

test("scripts can authenticate with a Bearer passcode", async () => {
  const { handleApiAccess } = await importAccessGate();

  const allowed = await handleApiAccess(
    apiRequest("/api/banks", { headers: { Authorization: `Bearer ${PASSCODE}` } }),
    PASSCODE,
    NOW,
  );
  assert.equal(allowed, null);

  const denied = await handleApiAccess(
    apiRequest("/api/banks", { headers: { Authorization: "Bearer wrong" } }),
    PASSCODE,
    NOW,
  );
  assert.equal(denied.status, 401);
});

test("logout clears the session cookie", async () => {
  const { handleApiAccess, AUTH_COOKIE_NAME } = await importAccessGate();
  const response = await handleApiAccess(
    apiRequest("/api/auth/logout", { method: "POST" }),
    PASSCODE,
    NOW,
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie"), new RegExp(`^${AUTH_COOKIE_NAME}=;`));
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
});

test("worker entry runs the gate before the app router", async () => {
  const worker = await readFile(new URL("../worker/index.ts", import.meta.url), "utf8");
  const gateIndex = worker.indexOf("handleApiAccess(request, env.APP_PASSCODE)");
  const routerIndex = worker.indexOf("handler.fetch(request, env, ctx)");
  assert.ok(gateIndex > 0, "worker must call handleApiAccess");
  assert.ok(gateIndex < routerIndex, "gate must run before handler.fetch");
});
