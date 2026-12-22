import { describe, expect, test } from 'vitest';
import { buildPublicApp } from '../../src/app/public-app.js';
import { createLogCapture } from '../helpers/log-capture.js';

const app = buildPublicApp({ logger: { level: 'info', stream: createLogCapture().stream } });

describe('GET /_gateway/health/live', () => {
  test('answers 200 without any dependency', async () => {
    const response = await app.inject('/_gateway/health/live');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  test.each(['HEAD', 'POST'] as const)('does not answer %s', async (method) => {
    const response = await app.inject({ method, url: '/_gateway/health/live' });
    expect(response.statusCode).toBe(404);
  });
});
