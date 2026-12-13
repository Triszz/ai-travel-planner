import { parseToolArguments } from '../domain/tool-arguments.js';
import {
  travelDistance,
  travelMinutes,
  type TravelMatrix,
} from '../domain/travel-matrix.js';
import { defineTool, fail, ok, type ToolResult } from './tool.js';

/**
 * `get_travel_time`: the motorbike time and distance between two places.
 *
 * Arguments are model-supplied and untrusted; the matrix is backend data.
 * The direction is preserved, an unknown node is `NOT_FOUND`, and a `null`
 * entry is `NO_DATA` (never 0 minutes or 0 metres).
 */

const ARGUMENTS = {
  from: { kind: 'string', required: true },
  to: { kind: 'string', required: true },
} as const;

export interface TravelTimeData {
  readonly from: string;
  readonly to: string;
  readonly minutes: number;
  /**
   * The motorbike distance in metres.
   *
   * Absent only when the loaded matrix publishes no distance data at all. A
   * matrix that publishes distances but not for this pair is `NO_DATA`,
   * because "unknown" must not read as "0 m".
   */
  readonly distanceM?: number;
}

export type TravelMatrixLoader = () => Promise<TravelMatrix | null>;

export function getTravelTimeTool(loadMatrix: TravelMatrixLoader) {
  return defineTool({
    name: 'get_travel_time',
    description:
      'Motorbike travel time in minutes from one place to another. The matrix is asymmetric, so the direction matters. Use it to check whether a stop fits before the next one.',
    arguments: ARGUMENTS,
    parse(raw: unknown) {
      return parseToolArguments(raw, ARGUMENTS);
    },
    async execute(
      parsed: { from: string; to: string },
      _context,
    ): Promise<ToolResult<TravelTimeData>> {
      let matrix: TravelMatrix | null;

      try {
        matrix = await loadMatrix();
      } catch {
        return fail('NO_DATA', 'The travel-time matrix is not available.');
      }

      if (!matrix) {
        return fail('NO_DATA', 'The travel-time matrix is not available.');
      }

      const lookup = travelMinutes(matrix, parsed.from, parsed.to);

      if (lookup.kind === 'not-found') {
        return fail(
          'NOT_FOUND',
          'One of the places is not in the travel matrix.',
        );
      }

      if (lookup.kind === 'no-data') {
        return fail('NO_DATA', 'No known route between these two places.');
      }

      // Distances are published beside the times. A matrix with no distance
      // data at all simply has nothing to add; a matrix that has distances but
      // not for this pair must not report 0 metres.
      if (matrix.distanceM !== null) {
        const distance = travelDistance(matrix, parsed.from, parsed.to);

        if (distance.kind === 'no-data') {
          return fail('NO_DATA', 'No known distance between these two places.');
        }

        if (distance.kind === 'found') {
          return ok({
            from: parsed.from,
            to: parsed.to,
            minutes: lookup.minutes,
            distanceM: distance.metres,
          });
        }
      }

      return ok({ from: parsed.from, to: parsed.to, minutes: lookup.minutes });
    },
  });
}
