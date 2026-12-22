import { Redis, type RedisOptions } from 'ioredis';

/** Plan, section 7: a slow or missing Redis must fail fast, never hold requests. */
export const REDIS_OPTIONS = {
  commandTimeout: 50,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  // These would run INFO and CLIENT, which the ACL user is not allowed to call.
  enableReadyCheck: false,
  disableClientInfo: true,
  maintNotifications: 'disabled',
} as const satisfies RedisOptions;

/**
 * Commands are rejected until the `ready` event. The caller must listen to `error`:
 * reconnection is automatic, but ioredis prints errors that nobody handles.
 */
export function createRedisClient(url: string): Redis {
  return new Redis(url, REDIS_OPTIONS);
}
