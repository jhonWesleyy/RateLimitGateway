import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));

/** The only files that may know about an injected clock: the interface and its consumer. */
const ALLOWED = [join('adapters', 'redis', 'rate-limit-store.ts'), join('domain', 'ports.ts')];

/**
 * Threat T7: whoever controls the time controls the limits. Production must use the clock of
 * Redis, so no code in src/ may create a clock or pass one to the store.
 */
test('no code in src/ injects the time of the rate limiter', () => {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((file) =>
    file.endsWith('.ts'),
  );
  const mentions = files.filter((file) => /clock/i.test(readFileSync(join(SRC, file), 'utf8')));
  expect(mentions.sort()).toEqual(ALLOWED);

  const constructions = files.flatMap(
    (file) =>
      readFileSync(join(SRC, file), 'utf8').match(/new RedisRateLimitStore\([^)]*\)/g) ?? [],
  );
  expect(constructions.filter((call) => call.includes(','))).toEqual([]);
});
