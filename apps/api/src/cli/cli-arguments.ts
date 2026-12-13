/**
 * The command line of `agent:run`.
 *
 * ```
 * npm run agent:run --workspace=api -- \
 *   --data ../../data \
 *   --requests ../../travel-eval/dev-set/requests.jsonl \
 *   --out ../../m7-run
 * ```
 *
 * The parser is deliberately strict: an unknown flag, a repeated flag or a
 * missing value is an error, never a silently ignored argument. A run that
 * misunderstood its own inputs would produce artifacts that look valid.
 */

export interface CliOptions {
  /** The data folder: places, menu items, travel matrix and weather. */
  readonly dataDir: string;
  /** The requests file, one JSON request per line. */
  readonly requestsPath: string;
  /** The output directory for `plans.jsonl` and `tool-log.jsonl`. */
  readonly outDir: string;
  /** Only the first N requests, for a quick smoke run. */
  readonly limit: number | null;
}

export type CliArguments =
  | { readonly ok: true; readonly options: CliOptions }
  | { readonly ok: false; readonly message: string };

export const USAGE = [
  'Usage: agent:run --data <dir> --requests <file> --out <dir> [--limit <n>]',
  '',
  '  --data      the data folder (places.json, menu_items.json,',
  '              travel_time_matrix.json, weather.json)',
  '  --requests  one JSON request per line',
  '  --out       the directory that receives plans.jsonl and tool-log.jsonl',
  '  --limit     process only the first n requests',
].join('\n');

const KNOWN_FLAGS = ['--data', '--requests', '--out', '--limit'] as const;

export function parseCliArguments(argv: readonly string[]): CliArguments {
  const values = new Map<string, string>();

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;

    if (!(KNOWN_FLAGS as readonly string[]).includes(flag)) {
      return { ok: false, message: `Unknown argument "${flag}".\n${USAGE}` };
    }

    if (values.has(flag)) {
      return { ok: false, message: `"${flag}" was given twice.` };
    }

    const value = argv[index + 1];

    if (value === undefined || value.startsWith('--')) {
      return { ok: false, message: `"${flag}" needs a value.` };
    }

    values.set(flag, value);
    index += 1;
  }

  for (const required of ['--data', '--requests', '--out'] as const) {
    if (!values.has(required)) {
      return { ok: false, message: `"${required}" is required.\n${USAGE}` };
    }
  }

  let limit: number | null = null;
  const rawLimit = values.get('--limit');

  if (rawLimit !== undefined) {
    limit = Number(rawLimit);

    if (!Number.isSafeInteger(limit) || limit < 1) {
      return {
        ok: false,
        message: '"--limit" must be a whole number of at least 1.',
      };
    }
  }

  return {
    ok: true,
    options: {
      dataDir: values.get('--data')!,
      requestsPath: values.get('--requests')!,
      outDir: values.get('--out')!,
      limit,
    },
  };
}
