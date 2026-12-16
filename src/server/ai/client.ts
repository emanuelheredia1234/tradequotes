import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { aiConfig } from "../env";
import { errorMessage, logger } from "../log";

const log = logger("ai");

export interface AiImage {
  data: Buffer;
  mediaType: "image/jpeg" | "image/png" | "image/webp";
}

export interface StructuredRequest<T> {
  /** Short name for logs and tests, e.g. "estimate". */
  purpose: string;
  schema: z.ZodType<T>;
  system: string;
  prompt: string;
  images?: AiImage[];
  /** Thinking depth. Low for tagging, medium for most work, high for careful analysis. */
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
  timeoutMs?: number;
}

export interface StructuredResult<T> {
  data: T;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/** Raised when no model answer is available; callers fall back to rule-based behaviour. */
export class AiUnavailableError extends Error {
  constructor(
    message: string,
    public readonly reason: "not_configured" | "refused" | "truncated" | "invalid_output" | "api_error",
  ) {
    super(message);
    this.name = "AiUnavailableError";
  }
}

type Override = <T>(request: StructuredRequest<T>) => Promise<StructuredResult<T>>;
const globalKey = Symbol.for("tradequotes.ai");
interface AiState {
  client: Anthropic | null;
  clientKey: string | null;
  override: Override | null;
  /** Model that last worked through a proxy that does not serve the configured one. */
  workingModel: string | null;
}
type G = typeof globalThis & { [globalKey]?: AiState };
const state: AiState = ((globalThis as G)[globalKey] ??= { client: null, clientKey: null, override: null, workingModel: null });

/** Tests replace the model with a deterministic function. Pass null to restore. */
export function setAiOverride(override: Override | null): void {
  state.override = override;
}

export function aiAvailable(): boolean {
  return state.override !== null || aiConfig().enabled;
}

function client(): Anthropic {
  const config = aiConfig();
  const key = `${config.apiKey}|${config.baseUrl}`;
  if (!state.client || state.clientKey !== key) {
    state.client = new Anthropic({ apiKey: config.apiKey ?? undefined, baseURL: config.baseUrl ?? undefined, maxRetries: 2 });
    state.clientKey = key;
  }
  return state.client;
}

/** Older models a hosting proxy may offer when it does not yet list the configured one. */
const PROXY_FALLBACK_MODELS = ["claude-opus-5", "claude-sonnet-5"];

function userContent(request: StructuredRequest<unknown>): Anthropic.ContentBlockParam[] {
  const blocks: Anthropic.ContentBlockParam[] = [];
  for (const image of request.images ?? []) {
    blocks.push({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data.toString("base64") } });
  }
  blocks.push({ type: "text", text: request.prompt });
  return blocks;
}

function checkStop(stopReason: string | null, purpose: string): void {
  if (stopReason === "refusal") throw new AiUnavailableError(`The model declined the ${purpose} request.`, "refused");
  if (stopReason === "max_tokens") throw new AiUnavailableError(`The ${purpose} answer was cut off.`, "truncated");
}

/** Direct Anthropic API: structured output plus the server-side refusal fallback. */
async function callFirstParty<T>(request: StructuredRequest<T>, model: string): Promise<StructuredResult<T>> {
  const message = await client().beta.messages.parse(
    {
      model,
      max_tokens: request.maxTokens ?? 16_000,
      system: request.system,
      messages: [{ role: "user", content: userContent(request) as Anthropic.Beta.BetaContentBlockParam[] }],
      output_config: { format: betaZodOutputFormat(request.schema), effort: request.effort ?? "medium" },
      // A policy decline is retried once on Anthropic's recommended substitute model inside the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    },
    { timeout: request.timeoutMs ?? 120_000 },
  );
  checkStop(message.stop_reason, request.purpose);
  if (message.parsed_output === null || message.parsed_output === undefined) {
    throw new AiUnavailableError(`The ${request.purpose} answer did not match the expected format.`, "invalid_output");
  }
  return { data: message.parsed_output as T, model: message.model, inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens };
}

/** Through a proxy (for example a hosting provider's managed AI): plain structured output, no beta features. */
async function callProxy<T>(request: StructuredRequest<T>, model: string): Promise<StructuredResult<T>> {
  try {
    const message = await client().messages.parse(
      {
        model,
        max_tokens: request.maxTokens ?? 16_000,
        system: request.system,
        messages: [{ role: "user", content: userContent(request) }],
        output_config: { format: zodOutputFormat(request.schema), effort: request.effort ?? "medium" },
      },
      { timeout: request.timeoutMs ?? 120_000 },
    );
    checkStop(message.stop_reason, request.purpose);
    if (message.parsed_output !== null && message.parsed_output !== undefined) {
      return { data: message.parsed_output as T, model: message.model, inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens };
    }
    throw new AiUnavailableError(`The ${request.purpose} answer did not match the expected format.`, "invalid_output");
  } catch (err) {
    // Some proxies forward only the basic Messages API. Ask for JSON in text and validate it ourselves.
    if (!(err instanceof Anthropic.BadRequestError) || isModelError(err)) throw err;
    const message = await client().messages.create(
      {
        model,
        max_tokens: request.maxTokens ?? 16_000,
        system: `${request.system}\n\nReply with one JSON object only, no prose and no code fences, matching this JSON Schema:\n${JSON.stringify(z.toJSONSchema(request.schema))}`,
        messages: [{ role: "user", content: userContent(request) }],
      },
      { timeout: request.timeoutMs ?? 120_000 },
    );
    checkStop(message.stop_reason, request.purpose);
    const text = message.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    let json: unknown;
    try {
      json = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
    } catch {
      throw new AiUnavailableError(`The ${request.purpose} answer was not valid JSON.`, "invalid_output");
    }
    const parsed = request.schema.safeParse(json);
    if (!parsed.success) throw new AiUnavailableError(`The ${request.purpose} answer did not match the expected format.`, "invalid_output");
    return { data: parsed.data, model: message.model, inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens };
  }
}

function isModelError(err: unknown): boolean {
  if (err instanceof Anthropic.NotFoundError) return true;
  return err instanceof Anthropic.BadRequestError && /model/i.test(err.message) && /(not found|unknown|unsupported|not available|invalid)/i.test(err.message);
}

/**
 * Asks the model for an answer that matches `schema`. Throws AiUnavailableError
 * when AI is not configured or no usable answer came back, so every caller can
 * fall back to its rule-based path.
 */
export async function generateStructured<T>(request: StructuredRequest<T>): Promise<StructuredResult<T>> {
  if (state.override) return state.override(request);
  const config = aiConfig();
  if (!config.enabled) throw new AiUnavailableError("AI is not configured.", "not_configured");

  const started = Date.now();
  const models = config.firstParty ? [config.model] : [...new Set([state.workingModel ?? config.model, config.model, ...PROXY_FALLBACK_MODELS])];
  let lastError: unknown = null;
  for (const model of models) {
    try {
      const result = config.firstParty ? await callFirstParty(request, model) : await callProxy(request, model);
      if (!config.firstParty) state.workingModel = model;
      log.info(`${request.purpose} ok`, { model: result.model, ms: Date.now() - started, in: result.inputTokens, out: result.outputTokens });
      return result;
    } catch (err) {
      lastError = err;
      if (err instanceof AiUnavailableError) break;
      // Only a missing model is worth trying the next one for; anything else would fail the same way.
      if (!config.firstParty && isModelError(err)) continue;
      break;
    }
  }
  if (lastError instanceof AiUnavailableError) {
    log.warn(`${request.purpose} unavailable: ${lastError.message}`);
    throw lastError;
  }
  const detail =
    lastError instanceof Anthropic.AuthenticationError
      ? "The AI key was rejected."
      : lastError instanceof Anthropic.RateLimitError
        ? "The AI service is rate limiting requests."
        : lastError instanceof Anthropic.APIConnectionError
          ? "The AI service could not be reached."
          : lastError instanceof Anthropic.APIError
            ? `The AI service returned an error (${lastError.status ?? "unknown"}).`
            : errorMessage(lastError);
  log.warn(`${request.purpose} failed: ${detail}`);
  throw new AiUnavailableError(detail, "api_error");
}
