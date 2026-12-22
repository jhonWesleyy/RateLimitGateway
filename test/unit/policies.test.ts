import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ConfigError } from '../../src/config/config-error.js';
import { loadPolicies, parsePolicies } from '../../src/config/policies.js';

const free = { algorithm: 'token_bucket', capacity: 20, refillPerSecond: 1 };
const pro = { algorithm: 'sliding_window', limit: 1000, windowSeconds: 60 };
const route = {
  id: 'calculate',
  method: 'POST',
  pathPrefix: '/v1/calculate',
  plans: ['free'],
  algorithm: 'sliding_window',
  limit: 30,
  windowSeconds: 60,
};

function messageFor(input: unknown): string {
  try {
    parsePolicies(input);
  } catch (error) {
    if (error instanceof ConfigError) return error.message;
    throw error;
  }
  throw new Error('expected parsePolicies to fail');
}

describe('parsePolicies', () => {
  test('accepts plans and routes', () => {
    const input = { plans: { free, pro }, routes: [route] };
    expect(parsePolicies(input)).toEqual(input);
  });

  test('routes are optional', () => {
    expect(parsePolicies({ plans: { free } }).routes).toEqual([]);
  });

  test.each(['/', '/v1', '/v1/tax-rates_2.0~beta'])('accepts the prefix %s', (pathPrefix) => {
    expect(
      parsePolicies({ plans: { free }, routes: [{ ...route, pathPrefix }] }).routes,
    ).toHaveLength(1);
  });

  test.each([
    ['no plans', { plans: {} }, 'plans'],
    ['the reserved plan name', { plans: { none: free } }, 'plans'],
    ['a plan name with a separator', { plans: { 'a:b': free } }, 'plans'],
    ['an uppercase plan name', { plans: { Free: free } }, 'plans'],
    [
      'an unknown algorithm',
      { plans: { free: { ...free, algorithm: 'secretvalue' } } },
      'algorithm',
    ],
    ['a zero capacity', { plans: { free: { ...free, capacity: 0 } } }, 'capacity'],
    [
      'a fractional refill',
      { plans: { free: { ...free, refillPerSecond: 0.5 } } },
      'refillPerSecond',
    ],
    ['a limit above the ceiling', { plans: { pro: { ...pro, limit: 1_000_001 } } }, 'limit'],
    [
      'a window above the ceiling',
      { plans: { pro: { ...pro, windowSeconds: 86_401 } } },
      'windowSeconds',
    ],
    ['a string number', { plans: { pro: { ...pro, limit: 'secretvalue' } } }, 'limit'],
    ['an extra field', { plans: { pro: { ...pro, capacity: 1 } } }, 'plans.pro'],
    ['an extra top-level field', { plans: { pro }, extra: 'secretvalue' }, 'top level'],
    ['an unknown plan in a route', { plans: { pro }, routes: [route] }, 'routes.0.plans'],
    ['a route without plans', { plans: { free }, routes: [{ ...route, plans: [] }] }, 'plans'],
    ['a duplicated route id', { plans: { free }, routes: [route, route] }, 'routes.1.id'],
    ['an invalid route id', { plans: { free }, routes: [{ ...route, id: 'a:b' }] }, 'routes.0.id'],
    ['an unknown method', { plans: { free }, routes: [{ ...route, method: 'post' }] }, 'method'],
    ['a value that is not an object', 'secretvalue', 'top level'],
  ])('rejects %s', (_case, input, location) => {
    const message = messageFor(input);
    expect(message).toContain(location);
    expect(message).not.toContain('secretvalue');
  });

  test.each([
    'v1',
    '//v1',
    '/v1/',
    '/v1//x',
    '/v1/./x',
    '/v1/../x',
    '/v1/%63alculate',
    '/v1/tax:calc',
    '/v1/x;y',
    '/v1?x',
    '/ção',
    `/${'a'.repeat(2048)}`,
  ])('rejects the prefix %s', (pathPrefix) => {
    const message = messageFor({ plans: { free }, routes: [{ ...route, pathPrefix }] });
    expect(message).toContain('routes.0.pathPrefix');
    expect(message).not.toContain(pathPrefix);
  });
});

describe('loadPolicies', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rlg-policies-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true });
  });

  test('the versioned example is valid', () => {
    expect(Object.keys(loadPolicies('config/policies.example.json').plans)).toEqual([
      'free',
      'pro',
    ]);
  });

  test('reports a missing file', () => {
    expect(() => loadPolicies(join(dir, 'missing.json'))).toThrow(ConfigError);
    expect(() => loadPolicies(join(dir, 'missing.json'))).toThrow(
      /POLICIES_FILE.*could not be read/,
    );
  });

  test('reports invalid JSON without quoting the content', async () => {
    const file = join(dir, 'broken.json');
    await writeFile(file, '{"plans": secretvalue}');
    expect(() => loadPolicies(file)).toThrow(/POLICIES_FILE.*not valid JSON/);
    expect(() => loadPolicies(file)).not.toThrow(/secretvalue/);
  });
});
