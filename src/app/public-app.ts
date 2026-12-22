import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { handleClientError, handleError, handleNotFound } from '../http/errors.js';
import { registerHealthRoutes } from '../http/health-routes.js';
import { buildLoggerOptions, type LoggerConfig } from '../observability/logger.js';

export interface PublicAppDeps {
  logger: LoggerConfig;
}

export function buildPublicApp({ logger }: PublicAppDeps): FastifyInstance {
  const app = Fastify({
    logger: buildLoggerOptions(logger),
    genReqId: () => randomUUID(),
    // Only the routes in the API contract exist (plan, section 8.1).
    exposeHeadRoutes: false,
    // These two cover errors that happen before the error handler can run.
    frameworkErrors: handleError,
    clientErrorHandler: handleClientError,
  });
  app.setErrorHandler(handleError);
  app.setNotFoundHandler(handleNotFound);
  registerHealthRoutes(app);
  return app;
}
