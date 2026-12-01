"use client";

import { LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

/** Fired by the app's api() helper when /api/* answers 401 AUTH_REQUIRED. */
export const AUTH_REQUIRED_EVENT = "error-bank:auth-required";

type GateState = "unlocked" | "locked-initial" | "locked-expired";
type AuthStatus = { required?: boolean; authenticated?: boolean };

/**
 * Shows a passcode screen over the app when the server has APP_PASSCODE set
 * and this browser has no valid session cookie. With no passcode configured,
 * /api/auth/status reports `required: false` and this renders only children.
 */
export function PasscodeGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>("unlocked");
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/auth/status", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<AuthStatus>) : null))
      .then((status) => {
        if (cancelled || !status) return;
        if (status.required && !status.authenticated) setState("locked-initial");
      })
      .catch(() => undefined);

    function onAuthRequired() {
      setState((current) => (current === "unlocked" ? "locked-expired" : current));
    }
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    return () => {
      cancelled = true;
      window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    };
  }, []);

  useEffect(() => {
    if (state !== "unlocked") inputRef.current?.focus();
  }, [state]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passcode.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(data.error || "登录失败，请重试。");
        return;
      }
      setPasscode("");
      if (state === "locked-initial") {
        // Nothing loaded yet; reload so every request runs with the new cookie.
        window.location.reload();
        return;
      }
      // Session expired mid-use: keep the app's state, let the user retry.
      setState("unlocked");
    } catch {
      setError("网络异常，请重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {children}
      {state !== "unlocked" ? (
        <div className="passcode-gate" role="dialog" aria-modal="true" aria-labelledby="passcode-title">
          <form className="passcode-card" onSubmit={submit}>
            <LockKeyhole size={28} aria-hidden="true" />
            <h1 id="passcode-title">请输入访问口令</h1>
            <p>
              {state === "locked-expired"
                ? "登录已过期。重新输入口令后，再重试刚才的操作。"
                : "这是内部错题库，需要口令才能访问。"}
            </p>
            <input
              ref={inputRef}
              type="password"
              autoComplete="current-password"
              value={passcode}
              onChange={(event) => setPasscode(event.target.value)}
              placeholder="访问口令"
              aria-label="访问口令"
            />
            {error ? <p className="passcode-error">{error}</p> : null}
            <button type="submit" className="primary-button" disabled={busy || !passcode.trim()}>
              {busy ? "验证中…" : "进入"}
            </button>
          </form>
        </div>
      ) : null}
    </>
  );
}
