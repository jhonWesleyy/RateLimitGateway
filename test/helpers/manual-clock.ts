import type { Clock } from '../../src/domain/ports.js';

/** A clock that only moves when the test says so. */
export class ManualClock implements Clock {
  #now = Date.UTC(2026, 0, 1);

  now(): number {
    return this.#now;
  }

  advance(ms: number): void {
    this.#now += ms;
  }
}
