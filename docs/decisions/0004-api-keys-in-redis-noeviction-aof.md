# ADR 0004: API keys stored in Redis with noeviction and AOF

> Portuguese translation: [0004-api-keys-in-redis-noeviction-aof.pt-BR.md](0004-api-keys-in-redis-noeviction-aof.pt-BR.md).

- **Status:** Accepted
- **Date:** 2026-11-22
- **Amended:** 2026-12-22 (plan v2.1): index ordering, atomic creation and Redis version.

## Context
API key records (HMAC hash, plan, status, timestamps) must be durable: losing them locks
clients out. Rate-limit state, on the other hand, is ephemeral. The project should keep
dependencies minimal.

## Decision
Store key records in the same Redis used for rate limiting, configured with
`maxmemory-policy noeviction` and `appendonly yes` (AOF). Data model:
`rlg:key:<id>` (HASH, no TTL) and `rlg:keys:index` (ZSET with score 0 and members
`<createdAt, 13 digits>:<id>`, paginated with `ZRANGE ... BYLEX`, so keys created in the same
millisecond are neither skipped nor repeated). Both are written in one `MULTI`.
All rate-limit state has a TTL, so it expires on its own and never depends on eviction.
The domain accesses keys through a `KeyStore` interface, so the storage can be replaced by
changing one adapter.

The server is **Redis 8.2**, pinned by digest: it is supported until 2030-09, and since version
8 one of its license options is AGPLv3, an open source license.

## Alternatives considered
- **PostgreSQL / SQLite:** proper durability and queries, but one more service (or a file
  that does not work with several instances) and more dependencies.
- **Redis with an eviction policy (e.g., `allkeys-lru`):** under memory pressure Redis would
  silently delete client keys.
- **Keys in the configuration file:** no runtime create/revoke, and secrets in a file.
- **Redis 7.4:** only RSALv2/SSPL licenses.
- **Valkey 9:** BSD-3 license and a viable replacement, since nothing exclusive to Redis is
  used. Redis was kept because the specification names it; Valkey is not tested.

## Consequences
- ✅ A single stateful dependency; simple compose and tests.
- ✅ No silent loss of keys.
- ❌ When memory is full, writes fail. Rate-limit writes then follow the failure mode
  ([ADR 0005](0005-failure-modes-and-auth-cache.md)), and key creation fails with an error.
  This is preferred over losing keys.
- ❌ AOF adds disk I/O; acceptable at this scale.
- ❌ The `MULTI` spans two hash slots, so key creation would need changes on Redis Cluster (out
  of scope).
