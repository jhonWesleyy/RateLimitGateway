import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError } from './config-error.js';

const MAX_REQUESTS = 1_000_000;
const MAX_WINDOW_SECONDS = 86_400;
const MAX_PATH_LENGTH = 2_048;

// Names become part of Redis keys and metric labels, so separators are not allowed.
const NAME = /^[a-z0-9-]+$/;
/** Metrics label of requests without a valid key. */
const RESERVED_PLAN_NAME = 'none';

/**
 * Only unreserved characters (RFC 3986): the path guard rejects them when percent-encoded,
 * so no encoded form of a protected prefix can escape the match.
 */
const PATH_PREFIX = /^\/$|^(\/(?!\.{1,2}(\/|$))[A-Za-z0-9._~-]+)+$/;

const count = z.int().min(1).max(MAX_REQUESTS);

const tokenBucket = {
  algorithm: z.literal('token_bucket'),
  capacity: count,
  refillPerSecond: count,
};

const slidingWindow = {
  algorithm: z.literal('sliding_window'),
  limit: count,
  windowSeconds: z.int().min(1).max(MAX_WINDOW_SECONDS),
};

const planPolicy = z.discriminatedUnion('algorithm', [
  z.strictObject(tokenBucket),
  z.strictObject(slidingWindow),
]);

const routeMatch = {
  id: z.string().regex(NAME, { error: 'must use only a-z, 0-9 and "-"' }),
  method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']),
  pathPrefix: z
    .string()
    .max(MAX_PATH_LENGTH, { error: `must have at most ${String(MAX_PATH_LENGTH)} characters` })
    .regex(PATH_PREFIX, {
      error:
        'must be an absolute path without a trailing slash, using only letters, digits, "-", ".", "_", "~" and "/"',
    }),
  plans: z.array(z.string()).min(1),
};

const routePolicy = z.discriminatedUnion('algorithm', [
  z.strictObject({ ...routeMatch, ...tokenBucket }),
  z.strictObject({ ...routeMatch, ...slidingWindow }),
]);

const policiesSchema = z
  .strictObject({
    plans: z.record(z.string(), planPolicy),
    routes: z.array(routePolicy).default([]),
  })
  .superRefine(({ plans, routes }, context) => {
    const report = (path: (string | number)[], message: string) => {
      context.addIssue({ code: 'custom', path, message });
    };
    const planNames = new Set(Object.keys(plans));
    if (planNames.size === 0) report(['plans'], 'must have at least one plan');
    for (const name of planNames) {
      if (!NAME.test(name)) report(['plans', name], 'must use only a-z, 0-9 and "-"');
      if (name === RESERVED_PLAN_NAME) report(['plans', name], 'is a reserved name');
    }

    const routeIds = new Set<string>();
    routes.forEach((route, index) => {
      if (routeIds.has(route.id)) report(['routes', index, 'id'], 'must be unique');
      routeIds.add(route.id);
      if (!route.plans.every((plan) => planNames.has(plan))) {
        report(['routes', index, 'plans'], 'must reference existing plans');
      }
    });
  });

export type Policies = z.output<typeof policiesSchema>;

export function parsePolicies(input: unknown): Policies {
  const result = policiesSchema.safeParse(input);
  if (!result.success) throw ConfigError.fromZod('policies', result.error);
  return result.data;
}

export function loadPolicies(file: string): Policies {
  let content: string;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    throw new ConfigError('Invalid POLICIES_FILE: the file could not be read');
  }
  let input: unknown;
  try {
    input = JSON.parse(content);
  } catch {
    // The parser message quotes the content, so it is not repeated.
    throw new ConfigError('Invalid POLICIES_FILE: the content is not valid JSON');
  }
  return parsePolicies(input);
}
