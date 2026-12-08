import { getRuntime } from "../../../../lib/ai/server/runtime";
import { handleStatus } from "../../../../lib/ai/server/status";

/**
 * GET /api/ai/status — read-only: whether AI is available, the provider kind, model name and input budget (M4-B, B-D4).
 * Never returns the key or any other secret. Reading the request headers (access check) keeps this handler dynamic,
 * so it is answered at request time and never prerendered with build-time configuration.
 */
export async function GET(request: Request): Promise<Response> {
  return handleStatus(request, getRuntime().config);
}
