import { HttpError, isRecord, jsonError, JSON_BODY_LIMITS, readJsonBody } from "./requestGuards";

/**
 * Shared-passcode gate for /api/*.
 *
 * When the APP_PASSCODE secret is set, every /api/* request needs either the
 * session cookie issued by POST /api/auth/login or an
 * `Authorization: Bearer <APP_PASSCODE>` header (for scripts). When it is unset
 * the gate is off, so local dev keeps working without a login.
 *
 * The cookie holds `<expiry>.<HMAC-SHA256(passcode, expiry)>`, so changing
 * APP_PASSCODE signs everyone out and the cookie never contains the passcode.
 */

export const AUTH_COOKIE_NAME = "eb_session";
export const AUTH_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const AUTH_REQUIRED_CODE = "AUTH_REQUIRED";

const AUTH_STATUS_PATH = "/api/auth/status";
const AUTH_LOGIN_PATH = "/api/auth/login";
const AUTH_LOGOUT_PATH = "/api/auth/logout";
const COOKIE_PATH = "/api";
const TOKEN_CONTEXT = "error-bank-session-v1";
const MAX_PASSCODE_INPUT_CHARS = 512;

const encoder = new TextEncoder();

/**
 * Returns a Response to send for auth endpoints or unauthorised API calls, or
 * null when the request may continue to the app.
 */
export async function handleApiAccess(
  request: Request,
  configuredPasscode: unknown,
  nowMs = Date.now(),
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isApiPath(url.pathname)) return null;

  const passcode = normalizePasscode(configuredPasscode);
  const path = `/${pathSegments(url.pathname).join("/")}`;

  if (path === AUTH_STATUS_PATH) {
    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET");
    const authenticated = !passcode || (await isAuthorized(request, passcode, nowMs));
    return noStoreJson({ required: Boolean(passcode), authenticated });
  }

  if (path === AUTH_LOGIN_PATH) {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return login(request, passcode, url, nowMs);
  }

  if (path === AUTH_LOGOUT_PATH) {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return noStoreJson({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(url) });
  }

  if (!passcode) return null;
  if (await isAuthorized(request, passcode, nowMs)) return null;

  return noStoreJson(
    { error: "需要访问口令，请先登录。", code: AUTH_REQUIRED_CODE },
    401,
  );
}

/**
 * True when the router would treat this path as /api/*. vinext decodes each
 * segment and collapses empty segments before matching routes, so
 * `/%61pi/banks` and `//api/banks` both reach app/api; check the same way.
 * (The URL parser has already resolved `.`/`..` segments, including `%2e`.)
 */
export function isApiPath(pathname: string): boolean {
  const first = pathSegments(pathname)[0] ?? "";
  return /^api(?:$|[/\\?#])/i.test(first);
}

function pathSegments(pathname: string): string[] {
  return pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
}

export function normalizePasscode(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function isAuthorized(
  request: Request,
  passcode: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const authorization = request.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(authorization)?.[1]?.trim();
  if (bearer) return passcodeMatches(bearer, passcode);

  const token = readCookie(request.headers.get("cookie"), AUTH_COOKIE_NAME);
  return token ? verifySessionToken(token, passcode, nowMs) : false;
}

export async function createSessionToken(
  passcode: string,
  nowMs = Date.now(),
  ttlSeconds = AUTH_SESSION_TTL_SECONDS,
): Promise<string> {
  const expiresAt = Math.floor(nowMs / 1000) + ttlSeconds;
  return `${expiresAt}.${await signExpiry(passcode, expiresAt)}`;
}

export async function verifySessionToken(
  token: string,
  passcode: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return false;

  const expiresAt = Number(match[1]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt * 1000 <= nowMs) return false;

  const expected = await signExpiry(passcode, expiresAt);
  return timingSafeEqual(encoder.encode(match[2]), encoder.encode(expected));
}

export async function passcodeMatches(candidate: string, passcode: string): Promise<boolean> {
  if (!passcode) return false;
  // Compare fixed-length digests so neither content nor length leaks via timing.
  const [left, right] = await Promise.all([sha256(candidate), sha256(passcode)]);
  return timingSafeEqual(left, right);
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

async function login(
  request: Request,
  passcode: string,
  url: URL,
  nowMs: number,
): Promise<Response> {
  let candidate = "";
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMITS.small);
    candidate =
      isRecord(body) && typeof body.passcode === "string"
        ? body.passcode.trim().slice(0, MAX_PASSCODE_INPUT_CHARS)
        : "";
  } catch (error) {
    return jsonError(error, 400);
  }

  if (!passcode) return noStoreJson({ ok: true, required: false });

  if (!candidate || !(await passcodeMatches(candidate, passcode))) {
    return jsonError(new HttpError(401, "口令不正确。"));
  }

  const token = await createSessionToken(passcode, nowMs);
  return noStoreJson({ ok: true, required: true }, 200, {
    "Set-Cookie": sessionCookie(token, url, AUTH_SESSION_TTL_SECONDS),
  });
}

function sessionCookie(value: string, url: URL, maxAgeSeconds: number): string {
  const attributes = [
    `${AUTH_COOKIE_NAME}=${value}`,
    `Path=${COOKIE_PATH}`,
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Strict",
  ];
  // Secure on https; plain http://localhost stays usable for local testing.
  if (url.protocol === "https:") attributes.push("Secure");
  return attributes.join("; ");
}

function clearSessionCookie(url: URL): string {
  return sessionCookie("", url, 0);
}

async function signExpiry(passcode: string, expiresAt: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passcode),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${TOKEN_CONTEXT}:${expiresAt}`),
  );
  return base64Url(new Uint8Array(signature));
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left[index] ^ right[index];
  }
  return diff === 0;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function methodNotAllowed(allow: string): Response {
  return noStoreJson({ error: "不支持的请求方法。" }, 405, { Allow: allow });
}

function noStoreJson(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}
