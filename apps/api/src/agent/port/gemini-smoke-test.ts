/**
 * A real Gemini smoke test.
 *
 * It is deliberately NOT part of `npm test`: it needs GEMINI_API_KEY and the
 * network. It sends one tiny, controlled request and prints only safe
 * metadata, never the key, the prompt or any personal data.
 *
 * Run from `apps/api`:
 *   npx tsx src/agent/port/gemini-smoke-test.ts
 *
 * It never touches Save, the database or any user data.
 */

// The API loads its .env through the same entry-point import (see main.ts).
// A script started directly needs the same one line, or it sees no config.
import 'dotenv/config';

import {
  createGeminiClient,
  GeminiModelProvider,
  geminiConfigFromEnv,
  MissingGeminiApiKeyError,
} from './gemini-model-provider.js';

/** A controlled request: no user data, one trivial tool. */
const PROMPT = 'Reply with the single word: ready';

async function main(): Promise<void> {
  let config: { apiKey: string; model: string };

  try {
    config = geminiConfigFromEnv();
  } catch (error) {
    if (error instanceof MissingGeminiApiKeyError) {
      console.log('BLOCKED - API KEY NOT CONFIGURED');
      console.log(error.message);
      process.exitCode = 2;

      return;
    }

    throw error;
  }

  const provider = new GeminiModelProvider({
    client: createGeminiClient(config.apiKey),
    model: config.model,
    apiKey: config.apiKey,
  });

  const started = Date.now();

  const response = await provider.complete({
    system: 'You are a smoke test. Answer with one word.',
    messages: [{ role: 'user', content: PROMPT }],
    tools: [
      {
        name: 'smoke_tool',
        description:
          'A no-op tool used to check function-declaration compatibility.',
        argumentSchema: { ping: { kind: 'string', required: false } },
      },
    ],
    timeoutMs: 30_000,
  });

  const latencyMs = Date.now() - started;

  console.log(`model: ${config.model}`);
  console.log(`provider: ${provider.id}`);
  console.log(`latencyMs: ${latencyMs}`);

  if (response.kind === 'final') {
    console.log('result: OK (text response parsed)');
    console.log(`textLength: ${response.content.length}`);
  } else if (response.kind === 'tool-calls') {
    console.log('result: OK (function calling works)');
    console.log(
      `toolCalls: ${response.calls.map((call) => call.name).join(', ')}`,
    );
  } else {
    console.log('result: FAILED');
    console.log(
      `reason: ${response.kind === 'cancelled' ? 'the request was cancelled' : response.message}`,
    );
    process.exitCode = 1;
  }
}

void main();
