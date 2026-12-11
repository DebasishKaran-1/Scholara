import "server-only";
import { getAppPool, getAuthPool, withUser } from "../db/scope";
import { usedBytes } from "../dal/files";
import { checkRequest, guard, json, requireAccount } from "../http";
import { MAIL_DAY_MS, MAIL_MONTH_MS, mailCaps } from "../mail/send";
import { mailConfigured } from "../mail/mailer";
import { peek } from "../rate-limit";
import { quotaBytes } from "./files";

/**
 * What this deployment has used of its free allowances, so a limit never arrives as a surprise. Account figures are the caller's
 * own; the email figures are server-wide (one Resend allowance for everyone). Provider-side figures (Neon compute hours, R2 operations,
 * Workers requests, Groq tokens) are only visible in each provider's dashboard and are not guessed at here.
 */
async function usage(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const used = await withUser(getAppPool(), s.account.id, (db) => usedBytes(db));
  const caps = mailCaps();
  const pool = getAuthPool();
  const [day, month] = mailConfigured() ? await Promise.all([peek(pool, "mail:day", MAIL_DAY_MS), peek(pool, "mail:month", MAIL_MONTH_MS)]) : [0, 0];
  return json(200, {
    storage: { usedBytes: used, quotaBytes: quotaBytes() },
    email: { configured: mailConfigured(), sentToday: day, dailyCap: caps.day, sentThisMonth: month, monthlyCap: caps.month },
  });
}
export const handleUsage = guard(usage);
