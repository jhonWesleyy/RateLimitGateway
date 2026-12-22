import { randomUUID } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import type { Socket } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** Error contract (plan, section 8.3). Messages are fixed: they never quote the request. */
const ERRORS = {
  bad_request: [400, 'The request is malformed.'],
  invalid_path: [400, 'The request path is invalid.'],
  not_found: [404, 'Not found.'],
  request_timeout: [408, 'The request took too long to arrive.'],
  payload_too_large: [413, 'The request body is too large.'],
  uri_too_long: [414, 'A path parameter is too long.'],
  unsupported_media_type: [415, 'The content type is invalid or not supported.'],
  headers_too_large: [431, 'The request headers are too large.'],
  internal_error: [500, 'Internal error.'],
} as const satisfies Record<string, readonly [status: number, message: string]>;

export type ErrorCode = keyof typeof ERRORS;

/** Codes raised by Fastify and by Node's HTTP parser, before our own code runs. */
const FRAMEWORK_CODES = new Map<string, ErrorCode>([
  ['FST_ERR_BAD_URL', 'invalid_path'],
  ['FST_ERR_MAX_PARAM_LENGTH', 'uri_too_long'],
  ['FST_ERR_CTP_BODY_TOO_LARGE', 'payload_too_large'],
  ['FST_ERR_CTP_INVALID_MEDIA_TYPE', 'unsupported_media_type'],
  ['ERR_HTTP_REQUEST_TIMEOUT', 'request_timeout'],
  ['HPE_HEADER_OVERFLOW', 'headers_too_large'],
]);

export class AppError extends Error {
  override readonly name = 'AppError';
  readonly statusCode: number;

  constructor(readonly code: ErrorCode) {
    const [statusCode, message] = ERRORS[code];
    super(message);
    this.statusCode = statusCode;
  }
}

/** Translates any thrown value. Whatever is not known to be a client error becomes a 500. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (typeof error !== 'object' || error === null) return new AppError('internal_error');

  const { code, statusCode } = error as { code?: unknown; statusCode?: unknown };
  if (typeof code !== 'string') return new AppError('internal_error');

  const known = FRAMEWORK_CODES.get(code);
  if (known !== undefined) return new AppError(known);

  const isFastifyClientError =
    code.startsWith('FST_') &&
    typeof statusCode === 'number' &&
    statusCode >= 400 &&
    statusCode < 500;
  // HPE_* are the errors of Node's HTTP parser.
  return new AppError(
    isFastifyClientError || code.startsWith('HPE_') ? 'bad_request' : 'internal_error',
  );
}

function toBody(error: AppError, requestId: string) {
  return { error: { code: error.code, message: error.message, requestId } };
}

/** Used both as the error handler and as Fastify's `frameworkErrors`. */
export function handleError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  const appError = toAppError(error);
  if (appError.statusCode >= 500) {
    request.log.error({ err: error }, 'request failed');
  } else {
    // Only the code: framework messages quote the URL, query string included.
    request.log.info({ code: appError.code }, 'request rejected');
  }
  void reply.code(appError.statusCode).send(toBody(appError, request.id));
}

export function handleNotFound(request: FastifyRequest, reply: FastifyReply): void {
  handleError(new AppError('not_found'), request, reply);
}

/** HTTP/1.1 requires Host (RFC 9112, section 3.2). The connection closes, as in Node. */
export function requireHost(
  request: FastifyRequest,
  reply: FastifyReply,
  done: (error?: Error) => void,
): void {
  if (request.raw.httpVersion === '1.1' && request.headers.host === undefined) {
    void reply.header('connection', 'close');
    done(new AppError('bad_request'));
    return;
  }
  done();
}

/**
 * Answers errors of Node's HTTP parser (400, 408, 431). There is no request or reply yet,
 * so the response is written by hand and gets its own request id.
 */
export function handleClientError(
  this: FastifyInstance,
  error: NodeJS.ErrnoException,
  socket: Socket,
): void {
  // The client is gone: there is nobody to answer.
  if (error.code === 'ECONNRESET' || socket.destroyed) return;

  const parsed = toAppError(error);
  const appError = parsed.code === 'internal_error' ? new AppError('bad_request') : parsed;
  const requestId = randomUUID();
  this.log.info({ reqId: requestId, code: appError.code }, 'connection rejected');

  if (!socket.writable) {
    socket.destroy();
    return;
  }
  const body = JSON.stringify(toBody(appError, requestId));
  const { statusCode } = appError;
  socket.end(
    [
      `HTTP/1.1 ${String(statusCode)} ${STATUS_CODES[statusCode] ?? ''}`,
      'Content-Type: application/json; charset=utf-8',
      `Content-Length: ${String(Buffer.byteLength(body))}`,
      'Connection: close',
      '',
      body,
    ].join('\r\n'),
  );
}
