import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { Redis } from 'ioredis';
import { GenericContainer, Wait } from 'testcontainers';
import { REDIS_OPTIONS } from '../../src/adapters/redis/client.js';

/** redis:8.2-alpine (8.2.13), pinned by digest. */
const IMAGE = 'redis@sha256:c2f846a0f0768d6b8049518442de3de14b71e07e12a1450fcb2573602ac0dcf3';
const ACL_FILE = new URL('../../deploy/redis-users.acl', import.meta.url);

// The container lives for one test file and listens on a random local port.
const GATEWAY_PASSWORD = 'gateway-test-password';
const INSPECTOR_PASSWORD = 'inspector-test-password';

export interface TestRedis {
  /** URL of the restricted user, the same one that production uses. */
  readonly gatewayUrl: string;
  /** Unrestricted connection, only to prepare and inspect state. */
  readonly inspector: Redis;
  /** Opens a connection as the restricted user, with the production options. */
  connect(): Promise<Redis>;
  /** Deletes all data and clears the ACL log. */
  reset(): Promise<void>;
  stop(): Promise<void>;
}

/** The versioned rules plus what only a running server has: a password and an inspector. */
function buildAclFile(): string {
  const rules = readFileSync(ACL_FILE, 'utf8');
  const withPassword = rules.replace(/^user gateway .*$/m, `$& >${GATEWAY_PASSWORD}`);
  return `${withPassword.trimEnd()}\nuser inspector on >${INSPECTOR_PASSWORD} ~* &* +@all\n`;
}

async function open(url: string, commandTimeout: number): Promise<Redis> {
  const redis = new Redis(url, { ...REDIS_OPTIONS, commandTimeout });
  await once(redis, 'ready');
  return redis;
}

export async function startRedis(): Promise<TestRedis> {
  const container = await new GenericContainer(IMAGE)
    .withCopyContentToContainer([{ content: buildAclFile(), target: '/etc/redis-users.acl' }])
    .withCommand(['redis-server', '--aclfile', '/etc/redis-users.acl', '--save', ''])
    .withExposedPorts(6379)
    // The log alone is not enough: Docker may publish the port a moment later.
    .withWaitStrategy(
      Wait.forAll([Wait.forLogMessage(/Ready to accept connections/), Wait.forListeningPorts()]),
    )
    .start();
  const address = `${container.getHost()}:${String(container.getMappedPort(6379))}`;
  const gatewayUrl = `redis://gateway:${GATEWAY_PASSWORD}@${address}`;

  // The production timeout (50 ms) would make the tests depend on the speed of the machine.
  const timeout = 10_000;
  const inspector = await open(`redis://inspector:${INSPECTOR_PASSWORD}@${address}`, timeout);
  const clients = [inspector];

  return {
    gatewayUrl,
    inspector,
    async connect() {
      const client = await open(gatewayUrl, timeout);
      clients.push(client);
      return client;
    },
    async reset() {
      await inspector.flushall();
      await inspector.acl('LOG', 'RESET');
    },
    async stop() {
      for (const client of clients) client.disconnect();
      await container.stop();
    },
  };
}
