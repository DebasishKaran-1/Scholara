import "server-only";
import { type AiServerConfig, readConfig } from "./config";
import { createGroqClient, createGroqProvider } from "./groq";
import { createLimiter, type Limiter } from "./limiter";
import { createMockProvider, isMockScenario } from "./mock";
import { type AiProvider, ProviderError } from "./provider";
import { createTranscribeLimiter, type TranscribeLimiter } from "./transcribe-limiter";
import { createGroqAudioClient, createGroqTranscribeProvider, createMockTranscribeProvider, isTranscribeMockScenario, type TranscribeProvider } from "./transcribe-provider";

/**
 * Process-wide state for the AI route: configuration (read once at start; restart to change it), the free-tier limiter
 * and the Groq client. In mock mode, the x-scholara-mock-scenario header selects a MockProvider scenario; it is ignored
 * in Groq mode.
 */

export const MOCK_SCENARIO_HEADER = "x-scholara-mock-scenario";

interface Runtime {
  config: AiServerConfig;
  limiter: Limiter;
  groq?: AiProvider;
  transcribeLimiter: TranscribeLimiter;
  groqTranscribe?: TranscribeProvider;
}

let runtime: Runtime | undefined;

export function getRuntime(): Runtime {
  if (!runtime) {
    const config = readConfig();
    runtime = {
      config,
      limiter: createLimiter(config.limits, config.guard),
      transcribeLimiter: createTranscribeLimiter(config.transcribeLimits),
      ...(config.mode === "groq" && config.apiKey ? { groq: createGroqProvider(createGroqClient(config.apiKey)), groqTranscribe: createGroqTranscribeProvider(createGroqAudioClient(config.apiKey)) } : {}),
    };
  }
  return runtime;
}

/** A provider that is never called: handleChat answers 503 not_configured first when AI is off. */
const OFF_PROVIDER: AiProvider = {
  name: "off",
  open: () => Promise.reject(new ProviderError("auth", "AI is not configured.")),
};

const OFF_TRANSCRIBE_PROVIDER: TranscribeProvider = {
  name: "off",
  transcribe: () => Promise.reject(new ProviderError("auth", "AI is not configured.")),
};

/**
 * The provider for one request. The scenario header is read ONLY in mock mode (AI_PROVIDER=mock, a server-side QA
 * setting); in Groq mode and when AI is off, no request header influences the provider or the limits.
 */
export function providerFor(rt: Runtime, headers: Headers): AiProvider {
  if (rt.config.mode === "groq") return rt.groq ?? OFF_PROVIDER;
  if (rt.config.mode !== "mock") return OFF_PROVIDER;
  const s = headers.get(MOCK_SCENARIO_HEADER);
  return createMockProvider({ scenario: isMockScenario(s) ? s : "default", rateLimitHeaders: false });
}

/** The transcription provider for one request, the sibling of providerFor for POST /api/ai/transcribe. */
export function transcribeProviderFor(rt: Runtime, headers: Headers): TranscribeProvider {
  if (rt.config.mode === "groq") return rt.groqTranscribe ?? OFF_TRANSCRIBE_PROVIDER;
  if (rt.config.mode !== "mock") return OFF_TRANSCRIBE_PROVIDER;
  const s = headers.get(MOCK_SCENARIO_HEADER);
  return createMockTranscribeProvider({ scenario: isTranscribeMockScenario(s) ? s : "default" });
}
