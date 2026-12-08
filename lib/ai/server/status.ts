import "server-only";
import type { AiErrorBody, AiStatus } from "../types";
import { checkAccess } from "./access";
import type { AiServerConfig } from "./config";

/**
 * GET /api/ai/status (M4-B, decision B-D4): lets the AI Chat panel show "AI is off" before the user types.
 *
 * Read-only: it reads the configuration loaded at server start and changes nothing (no limiter reservation, no
 * provider call, no network). It returns ONLY an allow-list of fields that are not secret: whether AI is available,
 * which provider kind, the configured model name and the input budget. The API key, access token, limits, origins and
 * every other setting are never included. The same same-origin and optional token checks as the chat route apply.
 */

export function aiStatus(config: Pick<AiServerConfig, "mode" | "chatModel" | "budget">): AiStatus {
  const provider = config.mode === "off" ? null : config.mode;
  return {
    available: provider !== null,
    provider,
    model: provider ? config.chatModel : null,
    maxInputTokens: config.budget.maxInputTokens,
  };
}

const NO_STORE = { "Content-Type": "application/json", "Cache-Control": "no-store" } as const;

export function handleStatus(req: Request, config: AiServerConfig): Response {
  const denied = checkAccess(req.headers, config, { requireJson: false });
  if (denied) {
    const body: AiErrorBody = { error: { code: denied.code, message: denied.message } };
    return new Response(JSON.stringify(body), { status: denied.status, headers: NO_STORE });
  }
  return new Response(JSON.stringify(aiStatus(config)), { status: 200, headers: NO_STORE });
}
