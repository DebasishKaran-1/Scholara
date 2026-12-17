"use client";
import { useEffect, useRef, useState } from "react";
import ScholaraMark from "@/components/brand/ScholaraMark";
import { cloud } from "@/lib/store/cloud-client";

/** Dev-only: GOOGLE_CLIENT_ID/SECRET not being set is a one-line env fix, not a bug — but it should never fail silently. */
function warnIfGoogleHidden(google: boolean) {
  if (!google && process.env.NODE_ENV !== "production") {
    console.warn("[sign-in] Continue with Google is hidden: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET is not set.");
  }
}

/** Dev-only: no real mail provider configured is a one-line env fix, not a bug — but it should never fail silently either. */
function warnIfEmailHidden(email: boolean) {
  if (!email && process.env.NODE_ENV !== "production") {
    console.warn("[sign-in] Email sign-in is hidden: no real mail provider is configured.");
  }
}

/**
 * The required sign-in gate's only door (M-gate). A full page, not a dialog: there is no way to dismiss it, and closing the
 * tab is the only exit. The proxy sends every signed-out visitor here, with `next` set to the page they actually asked for.
 */

const RESEND_COOLDOWN_S = 60;

function useCountdown(from: number) {
  const [left, setLeft] = useState(0);
  const until = useRef(0);
  useEffect(() => {
    if (left <= 0) return;
    const t = window.setInterval(() => setLeft(Math.max(0, Math.ceil((until.current - Date.now()) / 1000))), 250);
    return () => window.clearInterval(t);
  }, [left]);
  return {
    seconds: left,
    start: () => {
      until.current = Date.now() + from * 1000;
      setLeft(from);
    },
  };
}

export default function SignInPage({ next, google, email: emailAvailable }: { next: string; google: boolean; email: boolean }) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);
  const resend = useCountdown(RESEND_COOLDOWN_S);

  useEffect(() => {
    warnIfGoogleHidden(google);
  }, [google]);
  useEffect(() => {
    warnIfEmailHidden(emailAvailable);
  }, [emailAvailable]);
  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
  }, [step]);

  const sendCode = async () => {
    setBusy("send");
    setError("");
    setNotice("");
    const r = await cloud.otpSend(email.trim().toLowerCase());
    setBusy(null);
    if (!r.ok) return setError(r.message);
    setStep("code");
    setNotice("We sent a 6-digit code to that address. It is valid for 10 minutes.");
    resend.start();
  };

  const verify = async () => {
    setBusy("verify");
    setError("");
    const r = await cloud.otpVerify(email.trim().toLowerCase(), code.trim());
    if (!r.ok) {
      setBusy(null);
      setCode("");
      return setError(r.message);
    }
    window.location.href = next; // a full navigation so the gate re-checks with the now-set session cookie
  };

  const useOtherEmail = () => {
    setStep("email");
    setCode("");
    setError("");
    setNotice("");
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg p-4">
      <div className="w-full max-w-sm rounded-xl border border-line bg-surface p-7 text-sm shadow-2xl">
        <div className="flex flex-col items-center gap-2 text-center">
          <span aria-hidden className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent-strong text-accent-ink"><ScholaraMark size={24} /></span>
          <span className="text-lg font-semibold text-fg">Scholara</span>
          <p className="text-[12px] leading-relaxed text-muted">Sign in to open your research workspace.</p>
        </div>

        {step === "email" && (
          <div className="mt-6 space-y-3">
            {google && (
              <>
                <a
                  href={`/api/auth/google?next=${encodeURIComponent(next)}`}
                  data-google-signin
                  className="flex h-11 w-full items-center justify-center gap-2.5 rounded-md border border-line bg-elevated text-[13px] font-semibold text-fg hover:border-accent/50 hover:bg-elevated/70"
                >
                  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.9 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13 17.7 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.6H24v9.1h12.6c-.5 3-2.2 5.4-4.7 7.1l7.3 5.6c4.3-3.9 6.8-9.7 6.8-17.2z" />
                    <path fill="#FBBC05" d="M10.5 19.3a14.2 14.2 0 0 0 0 9.1l-7.9 6.1a24 24 0 0 1 0-21.3z" />
                    <path fill="#34A853" d="M24 48c6.3 0 11.6-2.1 15.5-5.6l-7.3-5.6c-2.1 1.4-4.8 2.2-8.2 2.2-6.3 0-11.6-3.5-13.5-9.3l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
                  </svg>
                  Continue with Google
                </a>
                {emailAvailable && (
                  <div className="flex items-center gap-2 text-[11px] text-muted" aria-hidden>
                    <span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" />
                  </div>
                )}
              </>
            )}
            {emailAvailable ? (
              <form
                className="space-y-3"
                aria-label="Sign in with email"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendCode();
                }}
              >
                <label className="block text-[11px] text-muted">
                  Email
                  <input type="email" required autoFocus={!google} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} data-signin-email className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-[12px] text-fg outline-none focus:border-accent/60" />
                </label>
                {error && <p role="alert" data-signin-error className="text-[12px] text-red-300">{error}</p>}
                <button type="submit" disabled={busy === "send"} data-signin-send className="w-full rounded-md bg-accent-strong px-3 py-2 text-[12px] font-medium text-accent-ink hover:bg-accent-strong/90 disabled:bg-elevated disabled:text-muted">
                  {busy === "send" ? "Sending…" : "Send code"}
                </button>
              </form>
            ) : !google ? (
              <p className="text-center text-[12px] text-muted">Sign-in is temporarily unavailable. Please try again shortly.</p>
            ) : null}
          </div>
        )}

        {step === "code" && (
          <form
            className="mt-4 space-y-3"
            aria-label="Enter the code we emailed you"
            onSubmit={(e) => {
              e.preventDefault();
              void verify();
            }}
          >
            {notice && <p role="status" data-signin-notice className="text-[12px] text-muted">{notice}</p>}
            <label className="block text-[11px] text-muted">
              6-digit code sent to {email}
              <input
                ref={codeRef}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                data-signin-code
                className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-center text-[16px] tracking-[0.4em] text-fg outline-none focus:border-accent/60"
              />
            </label>
            {error && <p role="alert" data-signin-error className="text-[12px] text-red-300">{error}</p>}
            <button type="submit" disabled={busy === "verify" || code.length !== 6} data-signin-verify className="w-full rounded-md bg-accent-strong px-3 py-2 text-[12px] font-medium text-accent-ink hover:bg-accent-strong/90 disabled:bg-elevated disabled:text-muted">
              {busy === "verify" ? "Verifying…" : "Verify"}
            </button>
            <div className="flex items-center justify-between text-[12px]">
              <button type="button" data-signin-use-other onClick={useOtherEmail} className="text-muted underline hover:text-fg">Use a different email</button>
              <button type="button" data-signin-resend disabled={resend.seconds > 0 || busy === "send"} onClick={sendCode} className="text-muted underline hover:text-fg disabled:no-underline disabled:opacity-60">
                {resend.seconds > 0 ? `Resend code (${resend.seconds}s)` : busy === "send" ? "Sending…" : "Resend code"}
              </button>
            </div>
          </form>
        )}
      </div>
    </main>
  );
}
