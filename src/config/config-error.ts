import type { z } from 'zod';

/**
 * Invalid configuration. The message names the field and the rule, never the received
 * value: it is printed at startup and may refer to a secret.
 */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';

  static fromZod(source: string, error: z.ZodError): ConfigError {
    const lines = error.issues.map(
      (issue) => `  - ${issue.path.join('.') || 'top level'}: ${issue.message}`,
    );
    return new ConfigError(`Invalid ${source}:\n${lines.join('\n')}`);
  }
}
