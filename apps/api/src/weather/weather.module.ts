import { Module } from '@nestjs/common';

import { CLOCK, systemClock, type Clock } from '../common/clock.js';
import { OpenMeteoWeatherProvider } from './open-meteo.provider.js';
import { WEATHER_PROVIDER, type WeatherProvider } from './weather-provider.js';

/** One provider, so the agent, F5 and Save share a forecast and its cache. */
@Module({
  providers: [
    { provide: CLOCK, useValue: systemClock },
    {
      provide: WEATHER_PROVIDER,
      useFactory: (clock: Clock): WeatherProvider =>
        new OpenMeteoWeatherProvider({ clock }),
      inject: [CLOCK],
    },
  ],
  exports: [WEATHER_PROVIDER, CLOCK],
})
export class WeatherModule {}
