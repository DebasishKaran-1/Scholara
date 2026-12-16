import "server-only";
import type { MailMessage } from "./mailer";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const wrap = (to: string, subject: string, lines: string[], link?: { href: string; label: string }): MailMessage => ({
  to,
  subject,
  text: [...lines, ...(link ? ["", link.href] : []), "", "If you did not expect this email you can ignore it.", "— Scholara"].join("\n"),
  html: `<div style="font-family:system-ui,sans-serif;max-width:480px">${lines.map((l) => `<p>${esc(l)}</p>`).join("")}${link ? `<p><a href="${esc(link.href)}">${esc(link.label)}</a></p><p style="color:#666;font-size:12px">${esc(link.href)}</p>` : ""}<p style="color:#666;font-size:12px">If you did not expect this email you can ignore it.</p></div>`,
});

// The token travels in the URL fragment, which browsers never send to servers or in Referer headers.
export const verifyEmail = (to: string, base: string, token: string): MailMessage =>
  wrap(to, "Confirm your email for Scholara", ["Confirm this email address to finish setting up your Scholara account. The link works once and expires in 24 hours."], { href: `${base}/#verify=${token}`, label: "Confirm email" });
export const resetEmail = (to: string, base: string, token: string): MailMessage =>
  wrap(to, "Reset your Scholara password", ["Someone asked to reset the password for this Scholara account. The link works once and expires in 1 hour. Using it signs you out everywhere."], { href: `${base}/#reset=${token}&email=${encodeURIComponent(to)}`, label: "Choose a new password" });
export const passwordChangedEmail = (to: string): MailMessage =>
  wrap(to, "Your Scholara password was changed", ["The password for your Scholara account was just changed and all sessions were signed out.", "If this was not you, reset your password again and check your email account."]);
export const otpEmail = (to: string, code: string): MailMessage =>
  wrap(to, `${code} is your Scholara sign-in code`, [`Your Scholara sign-in code is ${code}. It is valid for 10 minutes.`]);
