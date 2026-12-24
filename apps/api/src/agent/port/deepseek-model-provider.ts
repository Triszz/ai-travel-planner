import { redactSecret } from './gemini-model-provider.js';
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
 * The DeepSeek Chat Completions adapter.
 *
 * Implements the provider-independent `ModelProvider` port using Node.js
 * native `fetch` against the DeepSeek Chat Completions API. Intended for the
 * CLI evaluation runner; production HTTP remains Gemini-only.
 */

/** The environment variable that holds the DeepSeek API key. Never printed. */
export const DEEPSEEK_API_KEY_ENV = 'DEEPSEEK_API_KEY';

/** The environment variable that overrides the DeepSeek model id. */
export const DEEPSEEK_MODEL_ENV = 'DEEPSEEK_MODEL';

/** Default DeepSeek model for tool-calling chat completions. */
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';

/** Documented DeepSeek Chat Completions API endpoint. */
export const DEFAULT_DEEPSEEK_ENDPOINT =
  'https://api.deepseek.com/chat/completions';

/** Thrown when the DeepSeek key is absent. Names the variable, never a value. */
export class MissingDeepSeekApiKeyError extends Error {
  constructor() {
    super(
      `${DEEPSEEK_API_KEY_ENV} is not set. Add it to your environment before running with MODEL_PROVIDER=deepseek.`,
    );
    this.name = 'MissingDeepSeekApiKeyError';
  }
}

export interface DeepSeekProviderOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly endpoint?: string;
  /** Optional `fetch` override for tests; defaults to global `fetch`. */
  readonly fetchImpl?: typeof fetch;
}

/** Reads DeepSeek config from env, or throws a safe error when key is missing. */
export function deepseekConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): { apiKey: string; model: string } {
  const apiKey = env[DEEPSEEK_API_KEY_ENV]?.trim();

  if (!apiKey) {
    throw new MissingDeepSeekApiKeyError();
  }

  const rawModel = env[DEEPSEEK_MODEL_ENV]?.trim();

  return {
    apiKey,
    model: rawModel ? rawModel : DEFAULT_DEEPSEEK_MODEL,
  };
}

// ---------------------------------------------------------------------------
// Schema and conversation translation.
// ---------------------------------------------------------------------------

interface DeepSeekFunctionTool {
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

interface DeepSeekToolCallPayload {
  readonly id: string;
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}

type DeepSeekMessage =
  | { readonly role: 'system'; readonly content: string }
  | { readonly role: 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string | null;
      readonly tool_calls?: readonly DeepSeekToolCallPayload[];
    }
  | {
      readonly role: 'tool';
      readonly tool_call_id: string;
      readonly name?: string;
      readonly content: string;
    };

function toJsonSchema(
  schema: ToolDefinitionForModel['argumentSchema'],
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [key, rule] of Object.entries(schema)) {
    const type =
      rule.kind === 'array'
        ? 'array'
        : rule.kind === 'integer'
          ? 'integer'
          : 'string';

    properties[key] = {
      type,
      ...(rule.kind === 'array' ? { items: { type: 'object' } } : {}),
      ...(rule.values ? { enum: [...rule.values] } : {}),
      ...(type === 'integer' && rule.min !== undefined
        ? { minimum: rule.min }
        : {}),
      ...(type === 'integer' && rule.max !== undefined
        ? { maximum: rule.max }
        : {}),
      ...(type === 'string' && rule.min !== undefined
        ? { minLength: rule.min }
        : {}),
      ...(type === 'string' && rule.max !== undefined
        ? { maxLength: rule.max }
        : {}),
    };

    if (rule.required) {
      required.push(key);
    }
  }

  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function toDeepSeekTools(
  tools: readonly ToolDefinitionForModel[],
): DeepSeekFunctionTool[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: toJsonSchema(tool.argumentSchema),
    },
  }));
}

function toDeepSeekMessages(
  system: string,
  messages: readonly ModelMessage[],
): DeepSeekMessage[] {
  const out: DeepSeekMessage[] = [{ role: 'system', content: system }];

  for (const message of messages) {
    if (message.role === 'user') {
      out.push({ role: 'user', content: message.content });
      continue;
    }

    if (message.role === 'assistant') {
      const toolCalls = message.toolCalls?.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: {
          name: call.name,
          arguments: JSON.stringify(call.arguments ?? {}),
        },
      }));

      out.push({
        role: 'assistant',
        content: message.content || (toolCalls?.length ? null : ''),
        ...(toolCalls && toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }

    out.push({
      role: 'tool',
      tool_call_id: message.toolCallId,
      ...(message.toolName ? { name: message.toolName } : {}),
      content: message.content,
    });
  }

  return out;
}

function classifyHttpStatus(status: number): string {
  if (status === 401 || status === 403) {
    return 'UNAUTHENTICATED';
  }

  if (status === 429) {
    return 'RATE_LIMITED';
  }

  if (status >= 500) {
    return 'UNAVAILABLE';
  }

  if (status === 400) {
    return 'INVALID_REQUEST';
  }

  return 'UNKNOWN';
}

interface RawToolCall {
  readonly id?: unknown;
  readonly function?: {
    readonly name?: unknown;
    readonly arguments?: unknown;
  };
}

interface RawCompletionResponse {
  readonly choices?: readonly {
    readonly finish_reason?: unknown;
    readonly message?: {
      readonly content?: unknown;
      readonly tool_calls?: unknown;
    };
  }[];
  readonly usage?: unknown;
}

/**
 * The provider's reported usage, or `undefined` when it reported none.
 *
 * A count is kept only when it is a non-negative safe integer: a provider
 * value that is missing or malformed is treated as unavailable, never as zero.
 */
function toUsage(metadata: unknown): ModelUsage | undefined {
  if (!isPlainObject(metadata)) {
    return undefined;
  }

  const count = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? value
      : undefined;

  const promptTokens = count(metadata.prompt_tokens);
  const completionTokens = count(metadata.completion_tokens);
  const totalTokens = count(metadata.total_tokens);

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseToolCalls(
  rawCalls: readonly unknown[],
  usage?: ModelUsage,
): ModelResponse {
  const calls: ModelToolCall[] = [];

  for (const raw of rawCalls) {
    if (!isPlainObject(raw)) {
      return {
        kind: 'error',
        message: 'DeepSeek returned a malformed tool call entry.',
      };
    }

    const tc = raw as RawToolCall;

    if (typeof tc.id !== 'string' || tc.id.length === 0) {
      return {
        kind: 'error',
        message: 'DeepSeek returned a tool call without an id.',
      };
    }

    const name = isPlainObject(tc.function) ? tc.function.name : undefined;

    if (typeof name !== 'string' || name.length === 0) {
      return {
        kind: 'error',
        message: 'DeepSeek returned a tool call without a name.',
      };
    }

    const rawArgs = isPlainObject(tc.function)
      ? tc.function.arguments
      : undefined;
    let parsedArgs: unknown;

    if (typeof rawArgs === 'string') {
      try {
        parsedArgs = JSON.parse(rawArgs);
      } catch {
        return {
          kind: 'error',
          message: 'DeepSeek returned malformed JSON tool arguments.',
        };
      }

      if (!isPlainObject(parsedArgs)) {
        return {
          kind: 'error',
          message:
            'DeepSeek returned tool arguments that are not a JSON object.',
        };
      }
    } else if (isPlainObject(rawArgs)) {
      parsedArgs = rawArgs;
    } else {
      return {
        kind: 'error',
        message: 'DeepSeek returned invalid tool arguments.',
      };
    }

    calls.push({
      id: tc.id,
      name,
      arguments: parsedArgs,
    });
  }

  return {
    kind: 'tool-calls',
    calls,
    ...(usage ? { usage } : {}),
  };
}

// ---------------------------------------------------------------------------
// The adapter.
// ---------------------------------------------------------------------------

export class DeepSeekModelProvider implements ModelProvider {
  readonly id: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: DeepSeekProviderOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_DEEPSEEK_MODEL;
    this.endpoint = options.endpoint ?? DEFAULT_DEEPSEEK_ENDPOINT;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.id = `deepseek:${this.model}`;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    if (request.signal?.aborted) {
      return { kind: 'cancelled' };
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Math.max(request.timeoutMs, 1),
    );
    const forwardAbort = () => controller.abort();

    request.signal?.addEventListener('abort', forwardAbort, { once: true });

    try {
      const tools = toDeepSeekTools(request.tools);
      const body = {
        model: this.model,
        messages: toDeepSeekMessages(request.system, request.messages),
        ...(tools.length > 0 ? { tools } : {}),
      };

      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const code = classifyHttpStatus(response.status);
        const message = redactSecret(
          `The DeepSeek request failed (${code}, status ${response.status}).`,
          this.apiKey,
        );

        return { kind: 'error', message };
      }

      let payload: RawCompletionResponse;

      try {
        payload = (await response.json()) as RawCompletionResponse;
      } catch {
        return {
          kind: 'error',
          message: 'DeepSeek returned a malformed JSON response.',
        };
      }

      return this.toResponse(payload);
    } catch {
      if (request.signal?.aborted || controller.signal.aborted) {
        return { kind: 'cancelled' };
      }

      const message = redactSecret(
        'The DeepSeek request failed (UNKNOWN).',
        this.apiKey,
      );

      return { kind: 'error', message };
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', forwardAbort);
    }
  }

  private toResponse(payload: RawCompletionResponse): ModelResponse {
    if (!isPlainObject(payload) || !Array.isArray(payload.choices)) {
      return {
        kind: 'error',
        message: 'DeepSeek returned no choices.',
      };
    }

    const usage = toUsage(payload.usage);

    const firstChoice = payload.choices[0];
    const finishReason = isPlainObject(firstChoice)
      ? firstChoice.finish_reason
      : undefined;

    if (finishReason === 'length') {
      return {
        kind: 'error',
        message:
          'DeepSeek response was truncated due to the output token limit.',
      };
    }

    const message = isPlainObject(firstChoice)
      ? firstChoice.message
      : undefined;

    if (!isPlainObject(message)) {
      return {
        kind: 'error',
        message: 'DeepSeek returned no usable content.',
      };
    }

    if (message.tool_calls !== undefined && message.tool_calls !== null) {
      if (!Array.isArray(message.tool_calls)) {
        return {
          kind: 'error',
          message: 'DeepSeek returned an invalid tool_calls payload.',
        };
      }

      if (message.tool_calls.length > 0) {
        return parseToolCalls(message.tool_calls, usage);
      }
    }

    if (finishReason === 'tool_calls') {
      return {
        kind: 'error',
        message:
          'DeepSeek finished with tool_calls but returned no tool calls.',
      };
    }

    if (typeof message.content === 'string' && message.content.length > 0) {
      return {
        kind: 'final',
        content: message.content,
        ...(usage ? { usage } : {}),
      };
    }

    return { kind: 'error', message: 'DeepSeek returned no usable content.' };
  }
}
