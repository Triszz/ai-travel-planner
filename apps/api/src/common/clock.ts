export const CLOCK = Symbol('CLOCK');

/** The current time, injected so tests can move it without waiting. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
