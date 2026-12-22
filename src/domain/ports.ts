/** Source of time, in milliseconds since the Unix epoch. */
export interface Clock {
  now(): number;
}

export interface TokenBucketPolicy {
  /** What the policy belongs to, such as `plan:free`. */
  readonly scope: string;
  readonly algorithm: 'token_bucket';
  /** Largest burst, in requests. */
  readonly capacity: number;
  readonly refillPerSecond: number;
}

export type RateLimitPolicy = TokenBucketPolicy;

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  /** Whole requests still available right after this one. */
  readonly remaining: number;
  /** Time until the full quota is available again. */
  readonly resetMs: number;
  /** Time until a request can be allowed; 0 when this one was. */
  readonly retryMs: number;
}

export interface RateLimitStore {
  /** Checks the policy for a key and, when allowed, consumes one request. Atomic. */
  consume(keyId: string, policy: RateLimitPolicy): Promise<RateLimitDecision>;
}
