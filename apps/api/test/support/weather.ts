import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildWeather } from '../../src/agent/domain/weather.js';
import { defaultReferenceDataDir } from '../../src/agent/http/reference-data-path.js';
import { FixtureWeatherProvider } from '../../src/weather/fixture-weather.provider.js';

/** The frozen `data/weather.json`, so no test reaches the live forecast. */
export function fixtureWeatherProvider(): FixtureWeatherProvider {
  return new FixtureWeatherProvider(
    buildWeather(
      JSON.parse(
        readFileSync(join(defaultReferenceDataDir(), 'weather.json'), 'utf8'),
      ),
    ),
  );
}
