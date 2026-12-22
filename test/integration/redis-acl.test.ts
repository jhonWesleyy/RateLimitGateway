import { once } from 'node:events';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createRedisClient } from '../../src/adapters/redis/client.js';
import { startRedis, type TestRedis } from '../helpers/redis-container.js';

let server: TestRedis;
let redis: Redis;

beforeAll(async () => {
  server = await startRedis();
  redis = await server.connect();
}, 120_000);

beforeEach(() => server.reset());

afterAll(() => server.stop());

describe('restricted Redis user', () => {
  test.each([
    ['FLUSHALL', []],
    ['KEYS', ['*']],
    ['CONFIG', ['GET', '*']],
    ['INFO', []],
    ['CLIENT', ['LIST']],
    ['ACL', ['LIST']],
    ['SCRIPT', ['FLUSH']],
    ['DEL', ['rlg:key:abc']],
    ['GET', ['rlg:key:abc']],
  ])('cannot run %s', async (command, args) => {
    await expect(redis.call(command, ...args)).rejects.toThrow(/^NOPERM/);
  });

  test('cannot touch keys outside rlg:*', async () => {
    await expect(redis.hgetall('other:key')).rejects.toThrow(/^NOPERM/);
    await expect(redis.hset('rlgx', 'field', 'value')).rejects.toThrow(/^NOPERM/);
  });

  test('is restricted inside Lua as well', async () => {
    const readOther = "return redis.call('HGETALL', 'other:key')";
    const flush = "return redis.call('FLUSHALL')";
    await expect(redis.eval(readOther, 0)).rejects.toThrow(/ACL failure|NOPERM/);
    await expect(redis.eval(flush, 0)).rejects.toThrow(/ACL failure|NOPERM/);
  });

  test('can run every command that the gateway needs', async () => {
    await expect(redis.ping()).resolves.toBe('PONG');
    await redis
      .multi()
      .hset('rlg:key:abc', { plan: 'free' })
      .zadd('rlg:keys:index', 0, '0000000000001:abc')
      .exec();
    await expect(redis.hgetall('rlg:key:abc')).resolves.toEqual({ plan: 'free' });
    await expect(
      redis.zrange('rlg:keys:index', '-', '+', 'BYLEX', 'LIMIT', 0, 10),
    ).resolves.toEqual(['0000000000001:abc']);
  });

  test('the default user is off', async () => {
    const [entry] = (await server.inspector.acl('LIST')).filter((user) =>
      user.startsWith('user default '),
    );
    expect(entry).toMatch(/^user default off /);
    expect(entry).toContain('-@all');
  });
});

describe('createRedisClient', () => {
  test('connects without running any command that the ACL denies', async () => {
    const client = createRedisClient(server.gatewayUrl);
    try {
      await once(client, 'ready');
      await expect(client.ping()).resolves.toBe('PONG');
      await expect(server.inspector.acl('LOG')).resolves.toEqual([]);
    } finally {
      client.disconnect();
    }
  });

  test('fails at once when Redis is unreachable, instead of queueing', async () => {
    const client = createRedisClient('redis://127.0.0.1:1');
    client.on('error', () => undefined);
    try {
      await expect(client.ping()).rejects.toThrow(/enableOfflineQueue/);
    } finally {
      client.disconnect();
    }
  });

  test('gives up on a command that Redis does not answer', async () => {
    const client = createRedisClient(server.gatewayUrl);
    try {
      await once(client, 'ready');
      await server.inspector.call('CLIENT', 'PAUSE', '500', 'ALL');
      await expect(client.ping()).rejects.toThrow('Command timed out');
    } finally {
      client.disconnect();
      await server.inspector.call('CLIENT', 'UNPAUSE');
    }
  });
});
