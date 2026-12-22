import { describe, expect, test } from 'vitest';
import { ConfigError } from '../../src/config/config-error.js';
import { loadEnv, SECRET_PLACEHOLDERS } from '../../src/config/env.js';

const PEPPER = 'pepper-value-for-tests-0123456789abcdef';
const TOKEN = 'admin-token-for-tests-0123456789abcdef';

const VALID = {
  UPSTREAM_URL: 'https://api.example.com/base',
  REDIS_URL: 'redis://gateway:redis-password@localhost:6379',
  API_KEY_PEPPER: PEPPER,
  ADMIN_TOKEN: TOKEN,
};

function errorFor(overrides: Record<string, string | undefined>): ConfigError {
  try {
    loadEnv({ ...VALID, ...overrides });
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected loadEnv to fail');
}

describe('valid configuration', () => {
  test('applies the documented defaults', () => {
    expect(loadEnv(VALID)).toEqual({
      PORT: 8080,
      INTERNAL_PORT: 9090,
      UPSTREAM_URL: 'https://api.example.com/base',
      UPSTREAM_TIMEOUT_MS: 10_000,
      UPSTREAM_AUTH_HEADER: undefined,
      UPSTREAM_AUTH_VALUE: undefined,
      REDIS_URL: 'redis://gateway:redis-password@localhost:6379',
      REDIS_FAILURE_MODE: 'open',
      API_KEY_PEPPER: PEPPER,
      ADMIN_TOKEN: TOKEN,
      API_KEY_ENV: 'live',
      TRUST_PROXY: false,
      SERVER_KEEPALIVE_MS: 72_000,
      UPSTREAM_KEEPALIVE_MS: 4_000,
      SHUTDOWN_GRACE_MS: 20_000,
      BODY_LIMIT_BYTES: 1_048_576,
      AUTH_CACHE_TTL_MS: 30_000,
      AUTH_CACHE_MAX: 10_000,
      POLICIES_FILE: 'config/policies.json',
      LOG_LEVEL: 'info',
    });
  });

  test('ignores unrelated variables', () => {
    expect(loadEnv({ ...VALID, HOME: '/root' })).not.toHaveProperty('HOME');
  });

  test('treats an empty value as not set', () => {
    const env = loadEnv({ ...VALID, PORT: '', UPSTREAM_AUTH_HEADER: '', UPSTREAM_AUTH_VALUE: '' });
    expect(env.PORT).toBe(8080);
    expect(env.UPSTREAM_AUTH_HEADER).toBeUndefined();
  });

  test('normalizes the upstream credential header name to lowercase', () => {
    const env = loadEnv({
      ...VALID,
      UPSTREAM_AUTH_HEADER: 'Authorization',
      UPSTREAM_AUTH_VALUE: 'Bearer upstream',
    });
    expect(env.UPSTREAM_AUTH_HEADER).toBe('authorization');
  });

  test('parses TRUST_PROXY as a list of addresses and CIDRs', () => {
    const env = loadEnv({ ...VALID, TRUST_PROXY: '10.0.0.0/8, 192.168.1.1,2400:cb00::/32' });
    expect(env.TRUST_PROXY).toEqual(['10.0.0.0/8', '192.168.1.1', '2400:cb00::/32']);
  });

  test.each([
    'redis://localhost',
    'redis://localhost/',
    'redis://localhost/0',
    'rediss://h:6380/0',
  ])('accepts database 0: %s', (url) => {
    expect(loadEnv({ ...VALID, REDIS_URL: url }).REDIS_URL).toBe(url);
  });
});

describe('invalid configuration names the variable and never shows the value', () => {
  test.each([
    ['PORT', '80a80'],
    ['PORT', '0'],
    ['PORT', '65536'],
    ['INTERNAL_PORT', '-9090'],
    ['UPSTREAM_URL', 'not-a-url-secretvalue'],
    ['UPSTREAM_URL', 'ftp://secretvalue.example.com'],
    ['UPSTREAM_URL', 'https://user:secretvalue@example.com'],
    ['UPSTREAM_URL', 'https://example.com/?token=secretvalue'],
    ['UPSTREAM_URL', 'https://example.com/#secretvalue'],
    ['UPSTREAM_TIMEOUT_MS', '1.5e9'],
    ['REDIS_URL', 'http://secretvalue:6379'],
    ['REDIS_URL', 'redis://:secretvalue@localhost/1'],
    ['REDIS_URL', 'redis://:secretvalue@localhost/0?db=2'],
    ['REDIS_URL', 'redis://:secretvalue@localhost?db=2'],
    ['REDIS_URL', 'redis://:secretvalue@bad host'],
    ['REDIS_FAILURE_MODE', 'secretvalue'],
    ['API_KEY_PEPPER', 'secretvalue-too-short'],
    ['ADMIN_TOKEN', 'secretvalue-too-short'],
    ['API_KEY_ENV', 'secretvalue'],
    ['TRUST_PROXY', 'true'],
    ['TRUST_PROXY', '10.0.0.0/33'],
    ['TRUST_PROXY', '0.0.0.0/0'],
    ['TRUST_PROXY', '10.0.0.0/8,,secretvalue'],
    ['SERVER_KEEPALIVE_MS', '0'],
    ['UPSTREAM_KEEPALIVE_MS', 'secretvalue'],
    ['BODY_LIMIT_BYTES', '0'],
    ['AUTH_CACHE_TTL_MS', 'secretvalue'],
    ['AUTH_CACHE_MAX', '0'],
    ['LOG_LEVEL', 'secretvalue'],
  ])('%s=%s', (name, value) => {
    const error = errorFor({ [name]: value });
    expect(error.message).toContain(name);
    // Short numeric values such as "0" can appear in the text of a limit, so only the
    // recognizable ones are checked literally.
    if (value.length > 4) expect(error.message).not.toContain(value);
    expect(error.message).not.toContain('secretvalue');
  });

  test.each(['UPSTREAM_URL', 'REDIS_URL', 'API_KEY_PEPPER', 'ADMIN_TOKEN'])(
    '%s is required',
    (name) => {
      expect(errorFor({ [name]: undefined }).message).toContain(`${name}: is required`);
    },
  );

  test.each(['API_KEY_PEPPER', 'ADMIN_TOKEN'] as const)(
    '%s rejects its .env.example placeholder',
    (name) => {
      const placeholder = SECRET_PLACEHOLDERS[name];
      expect(placeholder.length).toBeGreaterThanOrEqual(32);
      const error = errorFor({ [name]: placeholder });
      expect(error.message).toContain(name);
      expect(error.message).not.toContain(placeholder);
    },
  );

  test('reports every invalid variable at once', () => {
    const { message } = errorFor({ PORT: 'x', LOG_LEVEL: 'x' });
    expect(message).toContain('PORT');
    expect(message).toContain('LOG_LEVEL');
  });

  test('keeps nothing but the message on the error object', () => {
    const error = errorFor({ API_KEY_PEPPER: 'secretvalue-too-short' });
    const everything = JSON.stringify(error, Object.getOwnPropertyNames(error));
    expect(everything).not.toContain('secretvalue');
    expect(error.cause).toBeUndefined();
  });
});

describe('rules between variables', () => {
  test('the two ports must differ', () => {
    expect(errorFor({ PORT: '9090' }).message).toContain('INTERNAL_PORT');
  });

  test.each([
    [{ UPSTREAM_AUTH_HEADER: 'authorization' }, 'UPSTREAM_AUTH_VALUE'],
    [{ UPSTREAM_AUTH_VALUE: 'secretvalue' }, 'UPSTREAM_AUTH_HEADER'],
  ])('the upstream credential needs both variables', (overrides, missing) => {
    const { message } = errorFor(overrides);
    expect(message).toContain(missing);
    expect(message).not.toContain('secretvalue');
  });

  test.each([
    'Host',
    'content-length',
    'X-API-Key',
    'Connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'Transfer-Encoding',
    'upgrade',
    'bad name',
    'bad:name',
  ])('rejects %s as the upstream credential header', (header) => {
    const { message } = errorFor({
      UPSTREAM_AUTH_HEADER: header,
      UPSTREAM_AUTH_VALUE: 'secretvalue',
    });
    expect(message).toContain('UPSTREAM_AUTH_HEADER');
    expect(message).not.toContain('secretvalue');
  });

  test('rejects an upstream credential that is not a valid header value', () => {
    const { message } = errorFor({
      UPSTREAM_AUTH_HEADER: 'authorization',
      UPSTREAM_AUTH_VALUE: 'secretvalue\r\nx-injected: 1',
    });
    expect(message).toContain('UPSTREAM_AUTH_VALUE');
    expect(message).not.toContain('secretvalue');
  });

  test('the shutdown deadline must leave room for requests in progress', () => {
    expect(errorFor({ SHUTDOWN_GRACE_MS: '14999' }).message).toContain('SHUTDOWN_GRACE_MS');
    expect(loadEnv({ ...VALID, SHUTDOWN_GRACE_MS: '15000' }).SHUTDOWN_GRACE_MS).toBe(15_000);
  });
});
