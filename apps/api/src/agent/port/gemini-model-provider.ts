import { GoogleGenAI } from '@google/genai';

import type {
  ModelMessage,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelToolCall,
  ModelUsage,
  ToolDefinitionForModel,
} from './model-provider.js';

/**
 * The Gemini adapter.
 *
 * It implements the provider-independent `ModelProvider` port, so the Agent
 * loop never imports a Gemini type. It only translates:
 *
 * - `ModelRequest` -> `models.generateContent` params;
 * - the SDK result -> the `ModelResponse` union.
 *
 * Tool execution is not its job: the loop and the registry own that.
 *
 * The SDK is reached through the small `GeminiClientPort` below, so tests can
 * script it without a network call or a key.
 */

/** The environment variable that holds the key. Its value is never printed. */
export const GEMINI_API_KEY_ENV = 'GEMINI_API_KEY';

/** The environment variable that overrides the model id. */
export const GEMINI_MODEL_ENV = 'GEMINI_MODEL';

/**
 * The default model (docs/models, docs/pricing, checked 2026-12-13).
 *
 * `gemini-3.5-flash-lite` is a stable Flash-Lite model, free of charge on the
 * Free Tier, with function calling. It was chosen over the larger Flash models
 * for this agent: the loop calls the model repeatedly and every hard rule
 * (money, plan rules, argument checks) runs in backend code, so latency and
 * quota matter more than raw model size. The 90-second run deadline makes a
 * ~600 ms model far safer than a ~24 s one.
 */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

/** Thrown when the key is absent. It names the variable, never a value. */
export class MissingGeminiApiKeyError extends Error {
  constructor() {
    super(
      `${GEMINI_API_KEY_ENV} is not set. Add it to the API .env file; see the README setup section.`,
    );
    this.name = 'MissingGeminiApiKeyError';
  }
}

/** Removes a secret from a string before it can reach a log or a response. */
export function redactSecret(text: string, secret: string | undefined): string {
  if (!secret) {
    return text;
  }

  return text.split(secret).join('[REDACTED]');
}

// ---------------------------------------------------------------------------
// The narrow SDK port (mirrors only what the adapter uses).
// ---------------------------------------------------------------------------

export interface GeminiFunctionDeclaration {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export interface GeminiPart {
  readonly text?: string;
  readonly functionCall?: {
    readonly id?: string;
    readonly name?: string;
    readonly args?: Record<string, unknown>;
  };
  readonly functionResponse?: {
    readonly id?: string;
    readonly name?: string;
    readonly response?: Record<string, unknown>;
  };
  /**
   * An opaque token the model attaches to a part (notably every function-call
   * part on Gemini 3). It must be sent back verbatim with that part, or the
   * next request is rejected with INVALID_ARGUMENT.
   */
  readonly thoughtSignature?: string;
}

export interface GeminiContent {
  readonly role?: string;
  readonly parts?: readonly GeminiPart[];
}

export interface GeminiGenerateParams {
  readonly model: string;
  readonly contents: readonly GeminiContent[];
  readonly config: {
    readonly systemInstruction: string;
    readonly tools: readonly [
      { readonly functionDeclarations: readonly GeminiFunctionDeclaration[] },
    ];
    readonly abortSignal: AbortSignal;
    readonly httpOptions: { readonly timeout: number };
  };
}

export interface GeminiGenerateResult {
  readonly candidates?: readonly {
    readonly content?: GeminiContent;
  }[];
  /**
   * The token counts the provider reported, when it reports any.
   *
   * The fields are optional and read defensively: an absent value stays
   * absent, and nothing is estimated.
   */
  readonly usageMetadata?: {
    readonly promptTokenCount?: number;
    readonly candidatesTokenCount?: number;
    readonly totalTokenCount?: number;
  };
}

export interface GeminiClientPort {
  readonly models: {
    generateContent(
      params: GeminiGenerateParams,
    ): Promise<GeminiGenerateResult>;
  };
}

export interface GeminiProviderOptions {
  readonly client: GeminiClientPort;
  readonly model: string;
  /** Only used for redaction in error messages. Never sent anywhere. */
  readonly apiKey?: string;
}

/** Builds the real SDK client. Only the composition root calls this. */
export function createGeminiClient(apiKey: string): GeminiClientPort {
  const sdk = new GoogleGenAI({ apiKey });

  return {
    models: {
      generateContent: (params) =>
        sdk.models.generateContent(
          params as unknown as Parameters<typeof sdk.models.generateContent>[0],
        ) as unknown as Promise<GeminiGenerateResult>,
    },
  };
}

/** Reads the configuration, or throws a safe error when the key is missing. */
export function geminiConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): { apiKey: string; model: string } {
  const apiKey = env[GEMINI_API_KEY_ENV];

  if (!apiKey) {
    throw new MissingGeminiApiKeyError();
  }

  // An empty value is the shipped template (`apps/api/.env.example` sets
  // `GEMINI_MODEL=`), so it must mean the default, not the model "".
  // `??` alone would keep "", and `gemini:` has no price: the spend ledger
  // then refuses every reservation (COST_UNKNOWN -> SPEND_CAP) before any
  // model call is made, so the agent can never generate a plan.
  const rawModel = env[GEMINI_MODEL_ENV]?.trim();

  return { apiKey, model: rawModel ? rawModel : DEFAULT_GEMINI_MODEL };
}

// ---------------------------------------------------------------------------
// Schema translation: the backend spec is the only source of truth.
// ---------------------------------------------------------------------------

function toGeminiSchema(
  schema: ToolDefinitionForModel['argumentSchema'],
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [key, rule] of Object.entries(schema)) {
    const type =
      rule.kind === 'array'
        ? 'ARRAY'
        : rule.kind === 'integer'
          ? 'INTEGER'
          : rule.kind === 'enum'
            ? 'STRING'
            : 'STRING';

    properties[key] = {
      type,
      // A structured list is declared as an array of anything: its inner shape
      // is the tool parser's business, not the model schema's.
      ...(rule.kind === 'array' ? { items: { type: 'OBJECT' } } : {}),
      ...(rule.values ? { enum: [...rule.values] } : {}),
      ...(rule.min !== undefined ? { minimum: rule.min } : {}),
      ...(rule.max !== undefined ? { maximum: rule.max } : {}),
    };

    if (rule.required) {
      required.push(key);
    }
  }

  return {
    type: 'OBJECT',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function toFunctionDeclarations(
  tools: readonly ToolDefinitionForModel[],
): GeminiFunctionDeclaration[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: toGeminiSchema(tool.argumentSchema),
  }));
}

// ---------------------------------------------------------------------------
// Conversation translation.
// ---------------------------------------------------------------------------

function toContents(messages: readonly ModelMessage[]): GeminiContent[] {
  const contents: GeminiContent[] = [];

  for (const message of messages) {
    if (message.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: message.content }] });
      continue;
    }

    if (message.role === 'assistant') {
      const parts: GeminiPart[] = [];

      if (message.content) {
        parts.push({ text: message.content });
      }

      for (const call of message.toolCalls ?? []) {
        parts.push({
          functionCall: {
            id: call.id,
            name: call.name,
            args: call.arguments as Record<string, unknown>,
          },
          // Echoed verbatim: Gemini 3 rejects a function call without it.
          ...(call.signature === undefined
            ? {}
            : { thoughtSignature: call.signature }),
        });
      }

      contents.push({ role: 'model', parts });
      continue;
    }

    // A tool result must answer a specific call, so it keeps that id.
    let response: Record<string, unknown>;

    try {
      response = JSON.parse(message.content) as Record<string, unknown>;
    } catch {
      response = { result: message.content };
    }

    contents.push({
      role: 'user',
      parts: [
        {
          functionResponse: {
            id: message.toolCallId,
            name: message.toolName,
            response,
          },
        },
      ],
    });
  }

  return contents;
}

// ---------------------------------------------------------------------------
// The adapter.
// ---------------------------------------------------------------------------

export class GeminiModelProvider implements ModelProvider {
  readonly id: string;
  private readonly client: GeminiClientPort;
  private readonly model: string;
  private readonly apiKey: string | undefined;

  constructor(options: GeminiProviderOptions) {
    this.client = options.client;
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.id = `gemini:${options.model}`;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    // Cancellation first: the run may already be over before a request is
    // made, and a request that cannot be answered must not be sent.
    if (request.signal?.aborted) {
      return { kind: 'cancelled' };
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Math.max(request.timeoutMs, 1),
    );
    // The run's own cancellation is forwarded, so an abandoned request is
    // aborted at the transport level instead of only being ignored.
    const forwardAbort = () => controller.abort();

    request.signal?.addEventListener('abort', forwardAbort, { once: true });

    try {
      const result = await this.client.models.generateContent({
        model: this.model,
        contents: toContents(request.messages),
        config: {
          systemInstruction: request.system,
          tools: [
            { functionDeclarations: toFunctionDeclarations(request.tools) },
          ],
          abortSignal: controller.signal,
          httpOptions: { timeout: Math.max(request.timeoutMs, 1) },
        },
      });

      return this.toResponse(result);
    } catch (error) {
      // A cancellation is not a provider failure: it must not be reported as
      // one, or the loop would treat a stopped run as a model error.
      if (request.signal?.aborted || controller.signal.aborted) {
        return { kind: 'cancelled' };
      }

      // A raw provider message can echo the key, a URL or an internal detail,
      // so only a safe classification is surfaced, then redacted as a guard.
      const status =
        typeof (error as { status?: unknown })?.status === 'number'
          ? (error as { status: number }).status
          : undefined;

      const code =
        status === 401 || status === 403
          ? 'UNAUTHENTICATED'
          : status === 429
            ? 'RATE_LIMITED'
            : status !== undefined && status >= 500
              ? 'UNAVAILABLE'
              : status === 400
                ? 'INVALID_REQUEST'
                : 'UNKNOWN';

      const message = redactSecret(
        `The Gemini request failed (${code}${status === undefined ? '' : `, status ${status}`}).`,
        this.apiKey,
      );

      return { kind: 'error', message };
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', forwardAbort);
    }
  }

  private toResponse(result: GeminiGenerateResult): ModelResponse {
    const parts = result.candidates?.[0]?.content?.parts ?? [];
    const calls: ModelToolCall[] = [];
    const texts: string[] = [];
    const usage = toUsage(result.usageMetadata);

    for (const [index, part] of parts.entries()) {
      if (part.functionCall) {
        const name = part.functionCall.name;

        if (!name) {
          return {
            kind: 'error',
            message: 'Gemini returned a function call without a name.',
          };
        }

        calls.push({
          // Gemini may omit the id; a stable fallback keeps call/result pairing.
          id: part.functionCall.id ?? `call-${index}-${name}`,
          name,
          arguments: part.functionCall.args ?? {},
          // Kept so the next turn can echo it back unchanged.
          ...(part.thoughtSignature === undefined
            ? {}
            : { signature: part.thoughtSignature }),
        });

        continue;
      }

      if (typeof part.text === 'string') {
        texts.push(part.text);
      }
    }

    if (calls.length > 0) {
      return usage === undefined
        ? { kind: 'tool-calls', calls }
        : { kind: 'tool-calls', calls, usage };
    }

    if (texts.length > 0) {
      const content = texts.join('');

      return usage === undefined
        ? { kind: 'final', content }
        : { kind: 'final', content, usage };
    }

    return { kind: 'error', message: 'Gemini returned no usable content.' };
  }
}

/**
 * The provider's reported usage, or `undefined` when it reported none.
 *
 * A count is kept only when it is a non-negative safe integer: a provider
 * value that is missing or malformed is treated as unavailable, never as zero.
 */
function toUsage(
  metadata: GeminiGenerateResult['usageMetadata'],
): ModelUsage | undefined {
  if (!metadata) {
    return undefined;
  }

  const count = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? value
      : undefined;

  const promptTokens = count(metadata.promptTokenCount);
  const completionTokens = count(metadata.candidatesTokenCount);
  const totalTokens = count(metadata.totalTokenCount);

  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined
  ) {
    return undefined;
  }

  return {
    ...(promptTokens === undefined ? {} : { promptTokens }),
    ...(completionTokens === undefined ? {} : { completionTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  };
}
