import { connect } from 'node:net';
import { once } from 'node:events';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';
import { buildPublicApp } from '../../src/app/public-app.js';
import { createLogCapture } from '../helpers/log-capture.js';
import { listen, parseResponse, sendRaw } from '../helpers/raw-http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
});

function createApp() {
  const logs = createLogCapture();
  app = buildPublicApp({ logger: { level: 'trace', stream: logs.stream } });
  return { app, logs };
}

function expectStandardError(body: unknown, code: string): void {
  expect(body).toEqual({
    error: {
      code,
      message: expect.any(String) as string,
      requestId: expect.stringMatching(UUID) as string,
    },
  });
}

describe('errors raised by a handler', () => {
  test('a forced 500 exposes neither the stack trace nor the message', async () => {
    const { app, logs } = createApp();
    app.get('/boom', () => {
      throw new Error('internal detail: db-host-1');
    });
    const response = await app.inject('/boom');
    expect(response.statusCode).toBe(500);
    expectStandardError(response.json(), 'internal_error');
    expect(response.body).not.toMatch(/db-host-1|at .*\.ts|Error:/);
    // The detail is available to the operator, under the same request id.
    const { requestId } = response.json<{ error: { requestId: string } }>().error;
    const entry = logs.entries().find((line) => line['level'] === 50);
    expect(entry).toMatchObject({
      reqId: requestId,
      err: { message: 'internal detail: db-host-1' },
    });
  });

  test('an unknown route uses the standard format and does not echo the URL', async () => {
    const { app, logs } = createApp();
    const response = await app.inject('/unknown?token=secretvalue');
    expect(response.statusCode).toBe(404);
    expectStandardError(response.json(), 'not_found');
    expect(response.body).not.toContain('unknown');
    expect(logs.text()).not.toContain('secretvalue');
  });

  test('a body above the limit uses the standard format', async () => {
    const { app } = createApp();
    app.post('/body', { bodyLimit: 10 }, () => 'ok');
    const response = await app.inject({
      method: 'POST',
      url: '/body',
      payload: { a: 'x'.repeat(20) },
    });
    expect(response.statusCode).toBe(413);
    expectStandardError(response.json(), 'payload_too_large');
  });

  test('an invalid content type uses the standard format', async () => {
    const { app } = createApp();
    app.post('/body', () => 'ok');
    const response = await app.inject({
      method: 'POST',
      url: '/body',
      headers: { 'content-type': 'invalid' },
      payload: 'x',
    });
    expect(response.statusCode).toBe(415);
    expectStandardError(response.json(), 'unsupported_media_type');
  });

  test('a route parameter that is too long uses the standard format', async () => {
    const { app } = createApp();
    app.get('/items/:id', () => 'ok');
    const response = await app.inject(`/items/${'a'.repeat(101)}`);
    expect(response.statusCode).toBe(414);
    expectStandardError(response.json(), 'uri_too_long');
  });
});

describe('errors raised before a request exists', () => {
  test('a malformed URL is answered without echoing or logging it', async () => {
    const { app, logs } = createApp();
    const port = await listen(app);
    const raw = await sendRaw(
      port,
      'GET /%zz-secretvalue?token=secretvalue HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n',
    );
    const response = parseResponse(raw);
    expect(response.status).toBe(400);
    expectStandardError(response.body, 'invalid_path');
    expect(raw).not.toContain('secretvalue');
    expect(logs.text()).not.toContain('token=secretvalue');
  });

  test.each([
    [
      'headers above 16 KiB',
      `GET / HTTP/1.1\r\nHost: x\r\nX-API-Key: secretvalue\r\nX-Big: ${'a'.repeat(17_000)}\r\n\r\n`,
      431,
      'headers_too_large',
    ],
    ['bytes that are not HTTP', 'secretvalue not http\r\n\r\n', 400, 'bad_request'],
  ])('%s', async (_case, payload, status, code) => {
    const { app, logs } = createApp();
    const raw = await sendRaw(await listen(app), payload);
    const response = parseResponse(raw);
    expect(response.status).toBe(status);
    expectStandardError(response.body, code);
    expect(response.headers).toContain('connection: close');
    expect(response.headers).toContain('content-type: application/json');
    // Node attaches the raw packet, with the client's headers, to parser errors.
    expect(logs.text()).not.toContain('secretvalue');
    expect(logs.text()).toContain(code);
  });

  test('a request that times out', async () => {
    const { app } = createApp();
    const port = await listen(app);
    // Node only checks for expired requests every 30 s, so the event is emitted directly on
    // a real server-side socket.
    const connection = once(app.server, 'connection');
    const client = connect(port, '127.0.0.1');
    const received: Buffer[] = [];
    client.on('data', (chunk: Buffer) => received.push(chunk));
    const [serverSocket] = (await connection) as [unknown];
    const timeout = Object.assign(new Error('Request timeout'), {
      code: 'ERR_HTTP_REQUEST_TIMEOUT',
    });
    app.server.emit('clientError', timeout, serverSocket);
    await once(client, 'close');
    const response = parseResponse(Buffer.concat(received).toString('utf8'));
    expect(response.status).toBe(408);
    expectStandardError(response.body, 'request_timeout');
  });

  test('a request without the Host header', async () => {
    const { app } = createApp();
    const raw = await sendRaw(await listen(app), 'GET /_gateway/health/live HTTP/1.1\r\n\r\n');
    const response = parseResponse(raw);
    expect(response.status).toBe(400);
    expectStandardError(response.body, 'bad_request');
    expect(response.headers).toContain('connection: close');
  });

  test('HTTP/1.0 does not require the Host header', async () => {
    const { app } = createApp();
    const raw = await sendRaw(await listen(app), 'GET /_gateway/health/live HTTP/1.0\r\n\r\n');
    expect(parseResponse(raw).status).toBe(200);
  });

  test('a connection reset is ignored', async () => {
    const { app, logs } = createApp();
    await listen(app);
    const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    app.server.emit('clientError', reset, { destroyed: true, writable: false });
    expect(logs.text()).not.toContain('ECONNRESET');
  });
});

describe('shutdown', () => {
  test('a request on an open connection is answered normally, then the connection closes', async () => {
    const { app } = createApp();
    let finishFirst = (): void => undefined;
    const pending = new Promise<void>((resolve) => (finishFirst = resolve));
    const started = new Promise<void>((resolve) => {
      app.get('/slow', async () => {
        resolve();
        await pending;
        return 'first';
      });
    });
    const client = connect(await listen(app), '127.0.0.1');
    const received: Buffer[] = [];
    client.on('data', (chunk: Buffer) => received.push(chunk));
    const disconnected = once(client, 'close');

    client.write('GET /slow HTTP/1.1\r\nHost: x\r\n\r\n');
    await started;
    const closed = app.close();
    // The server stops listening once the shutdown has really started.
    await expect.poll(() => app.server.listening).toBe(false);
    const secondArrived = once(app.server, 'request');
    client.write('GET /_gateway/health/live HTTP/1.1\r\nHost: x\r\n\r\n');
    await secondArrived;
    finishFirst();
    await Promise.all([closed, disconnected]);

    const raw = Buffer.concat(received).toString('utf8');
    const second = parseResponse(raw.slice(raw.lastIndexOf('HTTP/1.1 ')));
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ status: 'ok' });
    expect(second.headers).toContain('connection: close');
  });
});
