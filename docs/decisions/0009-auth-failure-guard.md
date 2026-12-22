# ADR 0009: No per-IP guard on authentication failures

> Portuguese translation: [0009-auth-failure-guard.pt-BR.md](0009-auth-failure-guard.pt-BR.md).

- **Status:** Accepted (reverses proposal P3 of plan v2)
- **Date:** 2026-12-22

## Context
Plan v2 counted authentication failures per IP in Redis and answered 429 after 20 failures in
15 minutes. The technical review found four problems:
1. Behind a load balancer or a corporate NAT, many clients share one IP, so the bad keys of one
   client block everyone whose key is not cached.
2. An IPv6 client usually controls a whole /64 (2^64 addresses). It evades the counter and
   creates unlimited keys; with `noeviction`, a full Redis triggers the rate limiter's
   fail-open mode.
3. `INCR` followed by `PEXPIRE` is not atomic: a crash between them blocks an IP forever.
4. The counter was read in the same pipeline as the key lookup, so the guard never saved Redis
   any work.

## Decision
Remove the guard. **An unauthenticated request never writes to Redis.** Malformed keys and keys
of another environment are rejected without touching Redis. Per-IP limits against floods belong
to the load balancer or CDN, which sees the real address and stops the traffic earlier.

## Alternatives considered
- **Keep it, corrected** (valid keys always pass, IPv6 grouped by /64, atomic Lua): it stops
  blocking legitimate clients, but it only turns a 401 into a 429 for requests that already
  fail, and costs one write per failure.
- **In-process limiter before the lookup:** protects Redis, but brings back the shared-IP
  problem and counts separately in each instance.

## Consequences
- ✅ No legitimate client is blocked by someone else's failures.
- ✅ Less code, state and configuration; limit state is bounded by valid keys × policies.
- ✅ Guessing a key stays infeasible: each secret has 256 random bits
  ([ADR 0008](0008-api-key-format-and-hmac-pepper.md)).
- ❌ A flood of well-formed random keys costs one `HGETALL` each. Accepted risk, visible in
  `rlg_auth_failures_total`.
- ❌ `ADMIN_TOKEN` has no attempt limit; it has at least 32 characters and its port is not
  published.
- ❌ `TRUST_PROXY` now only affects the `X-Forwarded-For` sent to the upstream. A wrong value is
  less visible, so the gateway logs one warning when a private or loopback peer sends
  `X-Forwarded-For` and `TRUST_PROXY=false`.
