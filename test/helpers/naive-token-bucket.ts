import type { Redis } from 'ioredis';
import type { RateLimitDecision, RateLimitPolicy, RateLimitStore } from '../../src/domain/ports.js';

/** Blocks every caller until `parties` of them have arrived. */
function createBarrier(parties: number): () => Promise<void> {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  let arrived = 0;
  return () => {
    arrived += 1;
    if (arrived === parties) resolve(undefined);
    return promise;
  };
}

/**
 * What the Lua script exists to avoid: read, decide in the client, then write. The barrier
 * finishes every read before the first write, so the race happens on every run. No refill:
 * the concurrency test runs at a single instant.
 */
export function createNaiveStores(clients: Redis[], calls: number): RateLimitStore[] {
  const everyoneHasRead = createBarrier(calls);
  return clients.map((redis) => ({
    async consume(keyId: string, policy: RateLimitPolicy): Promise<RateLimitDecision> {
      const key = `rlg:naive:${keyId}`;
      const [stored] = await redis.hmget(key, 'tokens');
      const tokens = stored == null ? policy.capacity : Number(stored);
      await everyoneHasRead();
      const allowed = tokens >= 1;
      const remaining = allowed ? tokens - 1 : tokens;
      if (allowed) await redis.hset(key, 'tokens', remaining);
      return { allowed, limit: policy.capacity, remaining, resetMs: 0, retryMs: 0 };
    },
  }));
}
