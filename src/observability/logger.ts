import type { FastifyRequest, FastifyServerOptions } from 'fastify';

/** The object form of Fastify's `logger` option: pino's options plus `stream`. */
type LoggerOptions = Exclude<NonNullable<FastifyServerOptions['logger']>, boolean>;

export interface LoggerConfig {
  level: string;
  /** Lowercase name of the header that carries the upstream credential, if any. */
  upstreamAuthHeader?: string;
  /** Destination; stdout when omitted. */
  stream?: { write(line: string): void };
}

const SENSITIVE_HEADERS = ['x-api-key', 'authorization', 'cookie', 'set-cookie'];

/**
 * Allowlist, because error objects carry extra data: ioredis attaches the command
 * arguments, Node attaches the raw request packet and undici can attach response bytes.
 * pino's default serializer would write all of it. The stack is left out as well.
 */
export function serializeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { name: 'NonError' };
  const { code } = error as { code?: unknown };
  return {
    name: error.name,
    ...(typeof code === 'string' ? { code } : {}),
    message: error.message,
  };
}

/** Neither headers nor query string: both may carry credentials or personal data. */
function serializeRequest(request: Pick<FastifyRequest, 'method' | 'url'>) {
  return { method: request.method, path: request.url.split('?', 1)[0] };
}

/**
 * Options for Fastify's `logger`, which creates the pino instance. The serializers already
 * leave headers out; `redact` is a second layer for header maps logged by mistake.
 */
export function buildLoggerOptions({
  level,
  upstreamAuthHeader,
  stream,
}: LoggerConfig): LoggerOptions {
  const headers = [...SENSITIVE_HEADERS];
  if (upstreamAuthHeader !== undefined && !headers.includes(upstreamAuthHeader)) {
    headers.push(upstreamAuthHeader);
  }
  return {
    level,
    redact: headers.flatMap((name) => [
      `["${name}"]`,
      `headers["${name}"]`,
      `*.headers["${name}"]`,
    ]),
    // Fastify's type requires `stack` in the serialized error; leaving it out is the point.
    serializers: {
      err: serializeError,
      req: serializeRequest,
    } as unknown as NonNullable<LoggerOptions['serializers']>,
    ...(stream === undefined ? {} : { stream }),
  };
}
