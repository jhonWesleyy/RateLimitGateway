import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { RedisRateLimitStore } from '../../src/adapters/redis/rate-limit-store.js';
import type { RateLimitDecision, RateLimitPolicy } from '../../src/domain/ports.js';
import { ManualClock } from '../helpers/manual-clock.js';
import { startRedis, type TestRedis } from '../helpers/redis-container.js';

/** 5 requests of burst, then one every 500 ms. */
const policy: RateLimitPolicy = {
  scope: 'plan:free',
  algorithm: 'token_bucket',
  capacity: 5,
  refillPerSecond: 2,
};
const STATE_KEY = 'rlg:rl:tb:{key:abc}:plan:free:tb:5:2';

let server: TestRedis;
let redis: Redis;
let clock: ManualClock;
let store: RedisRateLimitStore;

beforeAll(async () => {
  server = await startRedis();
  redis = await server.connect();
}, 120_000);

beforeEach(async () => {
  await server.reset();
  clock = new ManualClock();
  store = new RedisRateLimitStore(redis, clock);
});

afterAll(() => server.stop());

const consume = (): Promise<RateLimitDecision> => store.consume('abc', policy);

async function drain(): Promise<void> {
  for (let i = 0; i < policy.capacity; i++) await consume();
}

describe('token bucket', () => {
  test('allows a burst up to the capacity, then blocks', async () => {
    const decisions: RateLimitDecision[] = [];
    for (let i = 0; i < 6; i++) decisions.push(await consume());

    expect(decisions.map(({ allowed }) => allowed)).toEqual([true, true, true, true, true, false]);
    expect(decisions.map(({ remaining }) => remaining)).toEqual([4, 3, 2, 1, 0, 0]);
    expect(decisions.every(({ limit }) => limit === 5)).toBe(true);
  });

  test('reports the time until the bucket is full and until the next token', async () => {
    await expect(consume()).resolves.toMatchObject({ resetMs: 500, retryMs: 0 });
    for (let i = 0; i < 4; i++) await consume();
    await expect(consume()).resolves.toMatchObject({ resetMs: 2_500, retryMs: 500 });

    clock.advance(200);
    await expect(consume()).resolves.toMatchObject({ resetMs: 2_300, retryMs: 300 });
  });

  test('refills in proportion to the elapsed time', async () => {
    await drain();
    clock.advance(499);
    await expect(consume()).resolves.toMatchObject({ allowed: false, retryMs: 1 });
    clock.advance(1);
    await expect(consume()).resolves.toMatchObject({ allowed: true, remaining: 0 });

    clock.advance(1_250); // 2.5 tokens
    await expect(consume()).resolves.toMatchObject({ allowed: true, remaining: 1 });
    clock.advance(250); // the half token was kept
    await expect(consume()).resolves.toMatchObject({ allowed: true, remaining: 1 });
  });

  test('never holds more than the capacity', async () => {
    await consume();
    clock.advance(86_400_000);
    await expect(consume()).resolves.toMatchObject({ allowed: true, remaining: 4 });
  });

  test('a clock that goes back neither fails nor removes tokens', async () => {
    await consume();
    clock.advance(-60_000);
    await expect(consume()).resolves.toMatchObject({ allowed: true, remaining: 3 });
  });

  test('waiting exactly the reported retry always allows the request', async () => {
    // These refill rates have no exact binary fraction per ms: adding floats drifts below 1.
    for (const refillPerSecond of [3, 7, 9]) {
      const uneven = { ...policy, capacity: 2, refillPerSecond };
      let waited = false;
      for (let i = 0; i < 200; i++) {
        const { allowed, retryMs } = await store.consume('abc', uneven);
        if (waited) expect(allowed).toBe(true);
        waited = !allowed;
        clock.advance(allowed ? 13 : retryMs);
      }
    }
  });
});

describe('stored state', () => {
  test('a blocked request writes nothing', async () => {
    await drain();
    const before = await server.inspector.hgetall(STATE_KEY);
    expect(before).toEqual({ tokens: '0', ts: String(clock.now()) });
    clock.advance(100);
    await expect(consume()).resolves.toMatchObject({ allowed: false });
    await expect(server.inspector.hgetall(STATE_KEY)).resolves.toEqual(before);
  });

  test('expires after the time to refill plus one second', async () => {
    await consume();
    const ttl = await server.inspector.pttl(STATE_KEY);
    expect(ttl).toBeLessThanOrEqual(3_500);
    expect(ttl).toBeGreaterThan(2_500);
  });

  test('an expired key is a full bucket', async () => {
    await drain();
    await server.inspector.pexpireat(STATE_KEY, 1);
    await expect(server.inspector.exists(STATE_KEY)).resolves.toBe(0);
    await expect(consume()).resolves.toMatchObject({ allowed: true, remaining: 4 });
  });

  test('new parameters do not reuse the previous state', async () => {
    await drain();
    await expect(consume()).resolves.toMatchObject({ allowed: false });
    await expect(store.consume('abc', { ...policy, capacity: 6 })).resolves.toMatchObject({
      allowed: true,
      remaining: 5,
    });
    await expect(store.consume('abc', { ...policy, refillPerSecond: 3 })).resolves.toMatchObject({
      allowed: true,
      remaining: 4,
    });
  });

  test('each key and each scope has its own bucket', async () => {
    await drain();
    await expect(store.consume('other', policy)).resolves.toMatchObject({ remaining: 4 });
    await expect(
      store.consume('abc', { ...policy, scope: 'route:calculate' }),
    ).resolves.toMatchObject({ remaining: 4 });
  });
});

describe('time source', () => {
  async function redisTime(): Promise<number> {
    const [seconds, microseconds] = await server.inspector.time();
    return Number(seconds) * 1_000 + Math.floor(Number(microseconds) / 1_000);
  }

  test('without a clock, the script uses the time of Redis', async () => {
    const before = await redisTime();
    await new RedisRateLimitStore(redis).consume('abc', policy);
    const after = await redisTime();

    const ts = Number(await server.inspector.hget(STATE_KEY, 'ts'));
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });
});

describe('script loading', () => {
  test('recovers when Redis loses its script cache', async () => {
    await consume();
    await server.inspector.script('FLUSH');
    await expect(consume()).resolves.toMatchObject({ allowed: true, remaining: 3 });
  });

  test('runs only commands that the ACL allows', async () => {
    await consume();
    await new RedisRateLimitStore(redis).consume('abc', policy);
    await expect(server.inspector.acl('LOG')).resolves.toEqual([]);
  });
});
