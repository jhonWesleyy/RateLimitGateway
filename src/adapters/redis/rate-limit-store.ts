import { readFileSync } from 'node:fs';
import type { Redis } from 'ioredis';
import type {
  Clock,
  RateLimitDecision,
  RateLimitPolicy,
  RateLimitStore,
} from '../../domain/ports.js';

const SCRIPT = readFileSync(new URL('./scripts/rate-limit.lua', import.meta.url), 'utf8');

type ScriptReply = [
  allowed: 0 | 1,
  limit: number,
  remaining: number,
  resetMs: number,
  retryMs: number,
];

/** ioredis adds the method at runtime, in `defineCommand`. */
interface WithRateLimitCommand {
  rlgRateLimit(
    key: string,
    now: number | '',
    capacity: number,
    refillPerSecond: number,
  ): Promise<ScriptReply>;
}

/**
 * The parameters are part of the key, so changing a policy starts from a clean state. The
 * hash tag keeps every policy of one API key in the same Redis Cluster slot.
 */
function stateKey(keyId: string, { scope, capacity, refillPerSecond }: RateLimitPolicy): string {
  return `rlg:rl:tb:{key:${keyId}}:${scope}:tb:${String(capacity)}:${String(refillPerSecond)}`;
}

export class RedisRateLimitStore implements RateLimitStore {
  readonly #redis: Redis & WithRateLimitCommand;
  readonly #clock: Clock | undefined;

  /** @param clock only for tests; without it the script uses the clock of Redis. */
  constructor(redis: Redis, clock?: Clock) {
    // Runs EVALSHA, and EVAL when Redis does not have the script yet.
    redis.defineCommand('rlgRateLimit', { numberOfKeys: 1, lua: SCRIPT });
    this.#redis = redis as Redis & WithRateLimitCommand;
    this.#clock = clock;
  }

  async consume(keyId: string, policy: RateLimitPolicy): Promise<RateLimitDecision> {
    const [allowed, limit, remaining, resetMs, retryMs] = await this.#redis.rlgRateLimit(
      stateKey(keyId, policy),
      this.#clock?.now() ?? '',
      policy.capacity,
      policy.refillPerSecond,
    );
    return { allowed: allowed === 1, limit, remaining, resetMs, retryMs };
  }
}
