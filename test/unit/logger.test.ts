import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, test } from 'vitest';
import { buildLoggerOptions } from '../../src/observability/logger.js';
import { createLogCapture } from '../helpers/log-capture.js';

function createApp(upstreamAuthHeader?: string) {
  const logs = createLogCapture();
  const app: FastifyInstance = Fastify({
    logger: buildLoggerOptions({
      level: 'info',
      stream: logs.stream,
      ...(upstreamAuthHeader === undefined ? {} : { upstreamAuthHeader }),
    }),
  });
  return { app, logs };
}

describe('error serializer', () => {
  test('keeps only name, code and message', () => {
    const { app, logs } = createApp();
    const error = Object.assign(new Error('READONLY replica'), {
      code: 'ERR_TEST',
      command: { name: 'hset', args: ['rlg:key:abc', 'hash', 'secretvalue'] },
      rawPacket: Buffer.from('X-API-Key: secretvalue'),
      cause: new Error('secretvalue in cause'),
    });
    app.log.error({ err: error }, 'redis failed');
    expect(logs.entries()[0]?.['err']).toEqual({
      name: 'Error',
      code: 'ERR_TEST',
      message: 'READONLY replica',
    });
    expect(logs.text()).not.toContain('secretvalue');
  });

  test('applies when the error is the first argument', () => {
    const { app, logs } = createApp();
    app.log.error(Object.assign(new TypeError('boom'), { input: 'secretvalue' }));
    expect(logs.entries()[0]?.['err']).toEqual({ name: 'TypeError', message: 'boom' });
    expect(logs.text()).not.toContain('secretvalue');
  });

  test('does not write a thrown value that is not an error', () => {
    const { app, logs } = createApp();
    app.log.error({ err: { password: 'secretvalue' } }, 'odd');
    expect(logs.entries()[0]?.['err']).toEqual({ name: 'NonError' });
  });
});

describe('request logging', () => {
  test('writes the path without the query string and without headers', async () => {
    const { app, logs } = createApp();
    app.get('/x', () => 'ok');
    await app.inject({
      url: '/x?token=secretvalue',
      headers: { 'x-api-key': 'secretvalue', cookie: 'secretvalue' },
    });
    expect(logs.entries()[0]?.['req']).toEqual({ method: 'GET', path: '/x' });
    expect(logs.text()).not.toContain('secretvalue');
  });
});

describe('redaction', () => {
  test.each(['x-api-key', 'authorization', 'cookie', 'set-cookie', 'x-upstream-token'])(
    'masks %s wherever a header map is logged',
    (header) => {
      const { app, logs } = createApp('x-upstream-token');
      const headers = { [header]: 'secretvalue' };
      app.log.info(headers, 'top level');
      app.log.info({ headers }, 'headers');
      app.log.info({ upstream: { headers } }, 'nested');
      expect(logs.entries()).toHaveLength(3);
      expect(logs.text()).not.toContain('secretvalue');
      expect(logs.text().match(/\[Redacted\]/g)).toHaveLength(3);
    },
  );
});
