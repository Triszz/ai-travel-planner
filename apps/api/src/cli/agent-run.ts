import 'dotenv/config';

import {
  DEFAULT_DEEPSEEK_MODEL,
  DEEPSEEK_MODEL_ENV,
  deepseekConfigFromEnv,
  DeepSeekModelProvider,
} from '../agent/port/deepseek-model-provider.js';
import {
  createGeminiClient,
  DEFAULT_GEMINI_MODEL,
  GEMINI_MODEL_ENV,
  GeminiModelProvider,
  geminiConfigFromEnv,
} from '../agent/port/gemini-model-provider.js';
import type { ModelProvider } from '../agent/port/model-provider.js';
import { runCli } from './agent-run.cli.js';
import { retryingModel } from './retrying-model.js';
import { telemetryPathFromEnv } from '../observability/config.js';
import { createTelemetryRecorder } from '../observability/recorder.js';
import { createFileTelemetrySink } from '../observability/sink.js';

const MODEL_PROVIDER_ENV = 'MODEL_PROVIDER';

function selectModelProvider(): {
  inner: ModelProvider;
  modelEnv: string;
  defaultModel: string;
} {
  const rawProvider = process.env[MODEL_PROVIDER_ENV]?.trim().toLowerCase();
  const providerName = rawProvider ? rawProvider : 'gemini';

  if (providerName === 'gemini') {
    const config = geminiConfigFromEnv();

    return {
      inner: new GeminiModelProvider({
        client: createGeminiClient(config.apiKey),
        model: config.model,
        apiKey: config.apiKey,
      }),
      modelEnv: GEMINI_MODEL_ENV,
      defaultModel: DEFAULT_GEMINI_MODEL,
    };
  }

  if (providerName === 'deepseek') {
    const config = deepseekConfigFromEnv();

    return {
      inner: new DeepSeekModelProvider({
        apiKey: config.apiKey,
        model: config.model,
      }),
      modelEnv: DEEPSEEK_MODEL_ENV,
      defaultModel: DEFAULT_DEEPSEEK_MODEL,
    };
  }

  throw new Error(
    `Unsupported ${MODEL_PROVIDER_ENV} value: ${JSON.stringify(rawProvider)}. Supported values: gemini, deepseek.`,
  );
}

/**
 * The `agent:run` entry point.
 *
 * ```
 * npm run agent:run --workspace=api -- --data ../../data \
 *   --requests ../../travel-eval/dev-set/requests.jsonl --out ../../m7-run
 * ```
 *
 * The key is read from the environment and never printed. A missing key stops
 * the run with a message that names the variable, not a value.
 */
async function main(): Promise<void> {
  let selected: {
    inner: ModelProvider;
    modelEnv: string;
    defaultModel: string;
  };

  try {
    selected = selectModelProvider();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'The model configuration is missing.'}\n`,
    );
    process.exitCode = 2;

    return;
  }

  const model = retryingModel({
    inner: selected.inner,
    onRetry: (attempt, delayMs, reason) =>
      process.stdout.write(
        `retrying the model provider (${reason}) retry ${attempt} in ${delayMs} ms\n`,
      ),
  });

  process.stdout.write(
    `model: ${model.id} (${selected.modelEnv} overrides ${selected.defaultModel})\n`,
  );

  process.exitCode = await runCli({
    argv: process.argv.slice(2),
    model,
    log: (line) => process.stdout.write(`${line}\n`),
    // The same stream the API and the dashboard read, so a CLI run can be
    // inspected as a trace instead of only in the run summary.
    telemetry: createTelemetryRecorder({
      sink: createFileTelemetrySink(telemetryPathFromEnv(process.env)),
    }),
  });
}

await main();
