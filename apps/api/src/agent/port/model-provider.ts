/**
 * The model port.
 *
 * The Agent loop talks to a model only through this interface. A real provider
 * adapter implements it on the backend; tests inject a scripted fake, so no
 * test needs a network call or a provider key.
 *
 * The conversation is provider-independent: it can represent a full
 * tool-calling exchange (an assistant message that requests calls, then one
 * tool message per result, keyed by the same call id) without importing any
 * provider's message types.
 */

/**
 * A model-facing argument schema.
 *
 * It is derived from the backend's argument specification, so the two cannot
 * drift. It never lists identity or price fields, because the backend specs do
 * not accept them.
 */
export interface ModelArgumentSchema {
  readonly kind?: 'string' | 'integer' | 'enum' | 'array';
  readonly required?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly values?: readonly string[];
}

export interface ToolDefinitionForModel {
  readonly name: string;
  /** What the tool is for, and when to use it. */
  readonly description: string;
  /** The argument schema, keyed by argument name. */
  readonly argumentSchema: Readonly<Record<string, ModelArgumentSchema>>;
}

export interface ModelToolCall {
  readonly id: string;
  readonly name: string;
  /** Arguments exactly as the model produced them: untrusted JSON. */
  readonly arguments: unknown;
  /**
   * An opaque provider token attached to this call, if the provider issued
   * one. It is echoed back unchanged on the next turn; the loop never reads or
   * interprets it. Gemini 3 rejects a conversation whose function calls lost
   * their thought signature, so dropping it breaks the second turn.
   */
  readonly signature?: string;
}

/** A tool call as recorded in the assistant's own message. */
export interface AssistantToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
  /** The provider token from `ModelToolCall.signature`, echoed unchanged. */
  readonly signature?: string;
}

/**
 * One conversation turn.
 *
 * - `user`: the request or a repair instruction.
 * - `assistant`: the model's reply, optionally requesting tool calls.
 * - `tool`: the result of one call, carrying the id (and name) of that call.
 */
export type ModelMessage =
  | { readonly role: 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly toolCalls?: readonly AssistantToolCall[];
    }
  | {
      readonly role: 'tool';
      readonly content: string;
      readonly toolCallId: string;
      readonly toolName: string;
    };

export interface ModelRequest {
  readonly system: string;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly ToolDefinitionForModel[];
  /** Remaining milliseconds before the run deadline. */
  readonly timeoutMs: number;
}

export type ModelResponse =
  | { readonly kind: 'tool-calls'; readonly calls: readonly ModelToolCall[] }
  | { readonly kind: 'final'; readonly content: string }
  | { readonly kind: 'error'; readonly message: string };

export interface ModelProvider {
  readonly id: string;
  complete(request: ModelRequest): Promise<ModelResponse>;
}
