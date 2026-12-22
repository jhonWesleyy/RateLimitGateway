import { isIP } from 'node:net';
import { z } from 'zod';
import { ConfigError } from './config-error.js';

/** Values used in .env.example. Refusing them prevents a deploy with public secrets. */
export const SECRET_PLACEHOLDERS = {
  API_KEY_PEPPER: 'change-me-api-key-pepper-at-least-32-characters',
  ADMIN_TOKEN: 'change-me-admin-token-at-least-32-characters',
} as const;

const MAX_PORT = 65_535;
/** Longest delay that Node timers accept; above it they fire immediately. */
const MAX_TIMER_MS = 2_147_483_647;
/** Time that `ready` answers 503 before the server closes (plan, section 9). */
const SHUTDOWN_DRAIN_MS = 5_000;

const HTTP_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HTTP_HEADER_VALUE = /^[\x21-\x7e]([\t\x20-\x7e]*[\x21-\x7e])?$/;

/** Headers that the gateway or the HTTP client controls, or that are hop-by-hop. */
const FORBIDDEN_UPSTREAM_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'x-api-key',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

// Every rule has a fixed message, so no message can quote the received value.
const required = () => z.string({ error: 'is required' });

function integer(min: number, max: number, defaultValue: number) {
  return z
    .string()
    .regex(/^\d{1,10}$/, { error: 'must be an integer', abort: true })
    .transform(Number)
    .refine((value) => value >= min && value <= max, {
      error: `must be between ${String(min)} and ${String(max)}`,
    })
    .default(defaultValue);
}

function oneOf<const T extends readonly [string, ...string[]]>(
  values: T,
  defaultValue: NoInfer<T[number]>,
) {
  return z
    .string()
    .refine((value): value is T[number] => values.includes(value), {
      error: `must be one of: ${values.join(', ')}`,
    })
    .default(defaultValue);
}

function secret(name: keyof typeof SECRET_PLACEHOLDERS) {
  return required()
    .min(32, { error: 'must have at least 32 characters' })
    .refine((value) => value !== SECRET_PLACEHOLDERS[name], {
      error: 'must not be the .env.example placeholder',
    });
}

function isUpstreamUrl(value: string): boolean {
  const url = URL.parse(value);
  return (
    url !== null &&
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    url.username === '' &&
    url.password === '' &&
    !/[?#]/.test(value)
  );
}

/**
 * Only database 0 is accepted, because the ACL user cannot run SELECT. A query string is
 * refused as a whole: ioredis turns it into client options, and `?db=2` selects a database.
 */
function isRedisUrl(value: string): boolean {
  const url = URL.parse(value);
  return (
    url !== null &&
    (url.protocol === 'redis:' || url.protocol === 'rediss:') &&
    url.hostname !== '' &&
    ['', '/', '/0'].includes(url.pathname) &&
    !/[?#]/.test(value)
  );
}

function isAddressOrCidr(value: string): boolean {
  const [address = '', prefix, ...rest] = value.split('/');
  const version = isIP(address);
  if (version === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  // A /0 would trust every client, which is what TRUST_PROXY exists to prevent.
  return /^[1-9]\d{0,2}$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128);
}

const trustProxy = z
  .string()
  .default('false')
  .transform((value) => (value === 'false' ? false : value.split(',').map((item) => item.trim())))
  .refine((value) => value === false || value.every(isAddressOrCidr), {
    error: 'must be "false" or a comma-separated list of IP addresses or CIDRs',
  });

const envSchema = z
  .object({
    PORT: integer(1, MAX_PORT, 8080),
    INTERNAL_PORT: integer(1, MAX_PORT, 9090),
    UPSTREAM_URL: required().refine(isUpstreamUrl, {
      error: 'must be an http(s) URL without credentials, query string or fragment',
    }),
    UPSTREAM_TIMEOUT_MS: integer(1, MAX_TIMER_MS, 10_000),
    UPSTREAM_AUTH_HEADER: z
      .string()
      .regex(HTTP_TOKEN, { error: 'must be a valid HTTP header name' })
      .toLowerCase()
      .refine((name) => !FORBIDDEN_UPSTREAM_AUTH_HEADERS.has(name), {
        error: 'must not be a header controlled by the gateway or a hop-by-hop header',
      })
      .optional(),
    UPSTREAM_AUTH_VALUE: z
      .string()
      .regex(HTTP_HEADER_VALUE, { error: 'must be a valid HTTP header value' })
      .optional(),
    REDIS_URL: required().refine(isRedisUrl, {
      error: 'must be a redis:// or rediss:// URL for database 0, without a query string',
    }),
    REDIS_FAILURE_MODE: oneOf(['open', 'closed'], 'open'),
    API_KEY_PEPPER: secret('API_KEY_PEPPER'),
    ADMIN_TOKEN: secret('ADMIN_TOKEN'),
    API_KEY_ENV: oneOf(['live', 'test'], 'live'),
    TRUST_PROXY: trustProxy,
    SERVER_KEEPALIVE_MS: integer(1, MAX_TIMER_MS, 72_000),
    UPSTREAM_KEEPALIVE_MS: integer(1, MAX_TIMER_MS, 4_000),
    SHUTDOWN_GRACE_MS: integer(1, MAX_TIMER_MS, 20_000),
    BODY_LIMIT_BYTES: integer(1, MAX_TIMER_MS, 1_048_576),
    AUTH_CACHE_TTL_MS: integer(1, MAX_TIMER_MS, 30_000),
    AUTH_CACHE_MAX: integer(1, 1_000_000, 10_000),
    POLICIES_FILE: z.string().default('config/policies.json'),
    LOG_LEVEL: oneOf(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'], 'info'),
  })
  .superRefine((env, context) => {
    const report = (name: string, message: string) => {
      context.addIssue({ code: 'custom', path: [name], message });
    };
    if (env.PORT === env.INTERNAL_PORT) {
      report('INTERNAL_PORT', 'must be different from PORT');
    }
    if (env.UPSTREAM_AUTH_HEADER !== undefined && env.UPSTREAM_AUTH_VALUE === undefined) {
      report('UPSTREAM_AUTH_VALUE', 'is required when UPSTREAM_AUTH_HEADER is set');
    }
    if (env.UPSTREAM_AUTH_VALUE !== undefined && env.UPSTREAM_AUTH_HEADER === undefined) {
      report('UPSTREAM_AUTH_HEADER', 'is required when UPSTREAM_AUTH_VALUE is set');
    }
    if (env.SHUTDOWN_GRACE_MS < env.UPSTREAM_TIMEOUT_MS + SHUTDOWN_DRAIN_MS) {
      report(
        'SHUTDOWN_GRACE_MS',
        `must be at least UPSTREAM_TIMEOUT_MS + ${String(SHUTDOWN_DRAIN_MS)}`,
      );
    }
  });

export type Env = z.output<typeof envSchema>;

/** Validates the environment and fails fast, listing every invalid variable. */
export function loadEnv(source: Record<string, string | undefined>): Env {
  // Compose and --env-file turn `NAME=` into an empty string, which means "not set".
  const defined = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  const result = envSchema.safeParse(defined);
  if (!result.success) throw ConfigError.fromZod('environment', result.error);
  return result.data;
}
