import { errorCodes } from 'fastify';
import { describe, expect, test } from 'vitest';
import { AppError, toAppError } from '../../src/http/errors.js';

describe('toAppError', () => {
  test('keeps an AppError', () => {
    const error = new AppError('not_found');
    expect(toAppError(error)).toBe(error);
    expect(error.statusCode).toBe(404);
  });

  test.each([
    [new errorCodes.FST_ERR_BAD_URL('/%zz'), 'invalid_path', 400],
    [new errorCodes.FST_ERR_CTP_BODY_TOO_LARGE(), 'payload_too_large', 413],
    [new errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE('x'), 'unsupported_media_type', 415],
    [new errorCodes.FST_ERR_CTP_INVALID_CONTENT_LENGTH(), 'bad_request', 400],
    [{ code: 'FST_ERR_MAX_PARAM_LENGTH', statusCode: 414 }, 'uri_too_long', 414],
    [{ code: 'ERR_HTTP_REQUEST_TIMEOUT' }, 'request_timeout', 408],
    [{ code: 'HPE_HEADER_OVERFLOW' }, 'headers_too_large', 431],
    [{ code: 'HPE_INVALID_METHOD' }, 'bad_request', 400],
    [new Error('secret detail'), 'internal_error', 500],
    [Object.assign(new Error('secret detail'), { statusCode: 503 }), 'internal_error', 500],
    [null, 'internal_error', 500],
  ])('maps %s', (error, code, statusCode) => {
    const result = toAppError(error);
    expect(result).toMatchObject({ code, statusCode });
    expect(result.message).not.toContain('secret');
    expect(result.message).not.toContain('/%zz');
  });
});
