import { connect, type AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';

/** Starts the app on a random local port and returns the port. */
export async function listen(app: FastifyInstance): Promise<number> {
  await app.listen({ host: '127.0.0.1', port: 0 });
  return (app.server.address() as AddressInfo).port;
}

/** Sends raw bytes and returns everything received until the server closes the socket. */
export function sendRaw(port: number, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect(port, '127.0.0.1', () => socket.write(payload));
    socket.setTimeout(5_000, () => socket.destroy(new Error('no response in 5 s')));
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('close', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

export interface ParsedResponse {
  status: number;
  headers: string;
  body: unknown;
}

export function parseResponse(raw: string): ParsedResponse {
  const separator = raw.indexOf('\r\n\r\n');
  const headers = raw.slice(0, separator);
  return {
    status: Number(headers.split(' ')[1]),
    headers: headers.toLowerCase(),
    body: JSON.parse(raw.slice(separator + 4)) as unknown,
  };
}
