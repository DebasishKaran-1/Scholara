import { handleTranscribe } from "../../../../lib/ai/server/transcribe";
import { getRuntime, transcribeProviderFor } from "../../../../lib/ai/server/runtime";

/**
 * POST /api/ai/transcribe — voice-to-text for the AI Chat composer, via Groq's Whisper (whisper-large-v3-turbo).
 * Same on/off gate as /api/ai/chat: AI is off until GROQ_API_KEY is set on the server. See lib/ai/server/transcribe.ts.
 */

export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  const rt = getRuntime();
  return handleTranscribe(request, { config: rt.config, limiter: rt.transcribeLimiter, provider: transcribeProviderFor(rt, request.headers) });
}
