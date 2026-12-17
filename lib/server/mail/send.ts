import "server-only";
import type { Pool } from "pg";
import { hit } from "../rate-limit";
import { getMailer, type MailMessage, type MailResult } from "./mailer";

/**
 * Sends through the configured mailer, with a hard cap that keeps the account inside Resend's free tier (100/day, 3000/month):
 * defaults 90 and 2900, changeable with SCHOLARA_MAIL_DAILY_MAX / _MONTHLY_MAX. When a cap is reached nothing is sent and the
 * caller gets "limit". There is no billing-aware path: the cap is the safeguard against ever exceeding the free allowance.
 */
export const MAIL_DAY_MS = 24 * 3600_000;
export const MAIL_MONTH_MS = 30 * 24 * 3600_000;
export const mailCaps = () => ({ day: cap("SCHOLARA_MAIL_DAILY_MAX", 90), month: cap("SCHOLARA_MAIL_MONTHLY_MAX", 2900) });
const cap = (name: string, fallback: number) => Math.max(0, Math.floor(Number(process.env[name] ?? fallback)) || fallback);

export async function sendMail(pool: Pool, m: MailMessage): Promise<MailResult> {
  const mailer = getMailer();
  if (mailer.kind === "disabled") return { ok: false, reason: "not_configured" };
  if (mailer.kind === "resend" || mailer.kind === "brevo") {
    const day = await hit(pool, "mail:day", 24 * 3600_000, cap("SCHOLARA_MAIL_DAILY_MAX", 90));
    const month = await hit(pool, "mail:month", 30 * 24 * 3600_000, cap("SCHOLARA_MAIL_MONTHLY_MAX", 2900));
    if (!day.allowed || !month.allowed) return { ok: false, reason: "limit" };
  }
  const result = await mailer.send(m);
  if (!result.ok) console.error(`[mail] send failed: provider=${mailer.kind} reason=${result.reason}`);
  return result;
}
