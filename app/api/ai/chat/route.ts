import { handleChat } from "../../../../lib/ai/server/chat";
import { getRuntime, providerFor } from "../../../../lib/ai/server/runtime";

/**
 * POST /api/ai/chat — streams an AI answer as newline-delimited JSON (M4-A, approved decisions A1–A12, Revision 3).
 * Groq Free tier only, or the deterministic mock when AI_PROVIDER=mock. AI is off until GROQ_API_KEY is set on the
 * server. See lib/ai/server/chat.ts for the request flow and docs/M4-A-decisions.md for the decisions.
 */

// A streamed response ends at maxDuration. 300 s is the lowest cap among the hosts considered (A4).
export const maxDuration = 300;

export async function POST(request: Request): Promise<Response> {
  const rt = getRuntime();
  return handleChat(request, { config: rt.config, limiter: rt.limiter, provider: providerFor(rt, request.headers) });
}
