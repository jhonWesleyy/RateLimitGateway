import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { RedisRateLimitStore } from '../../src/adapters/redis/rate-limit-store.js';
import type { RateLimitPolicy, RateLimitStore } from '../../src/domain/ports.js';
import { ManualClock } from '../helpers/manual-clock.js';
import { createNaiveStores } from '../helpers/naive-token-bucket.js';
import { startRedis, type TestRedis } from '../helpers/redis-container.js';

const CONNECTIONS = 20;
const CALLS = 1_000;
const LIMIT = 100;
const policy: RateLimitPolicy = {
  scope: 'plan:free',
  algorithm: 'token_bucket',
  capacity: LIMIT,
  refillPerSecond: 1,
};

let server: TestRedis;
let clients: Redis[];

beforeAll(async () => {
  server = await startRedis();
  clients = await Promise.all(Array.from({ length: CONNECTIONS }, () => server.connect()));
}, 120_000);

beforeEach(() => server.reset());

afterAll(() => server.stop());

/** Issues every call before awaiting any, spread over all connections. */
async function countAllowed(stores: RateLimitStore[]): Promise<number> {
  const calls = Array.from({ length: CALLS / stores.length }, () =>
    stores.map((store) => store.consume('abc', policy)),
  ).flat();
  expect(calls).toHaveLength(CALLS);
  const decisions = await Promise.all(calls);
  return decisions.filter((decision) => decision.allowed).length;
}

describe(`${String(CALLS)} simultaneous requests over ${String(CONNECTIONS)} connections`, () => {
  test('the token bucket allows exactly the limit', async () => {
    // Time stands still, so no refill can add to the limit.
    const clock = new ManualClock();
    const stores = clients.map((redis) => new RedisRateLimitStore(redis, clock));
    await expect(countAllowed(stores)).resolves.toBe(LIMIT);
  });

  test('control: read, decide and write as separate steps exceeds the limit', async () => {
    await expect(countAllowed(createNaiveStores(clients, CALLS))).resolves.toBeGreaterThan(LIMIT);
  });
});
