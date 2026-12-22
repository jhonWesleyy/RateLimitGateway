import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { handleClientError, handleError, handleNotFound, requireHost } from '../http/errors.js';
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
    // Node would answer a missing Host with an empty 400; `requireHost` does it instead.
    http: { requireHostHeader: false },
    // While closing, a request on an open connection is served and the connection is closed.
    // Fastify's default is a 503 outside the standard format.
    return503OnClosing: false,
    // These two cover errors that happen before the error handler can run.
    frameworkErrors: handleError,
    clientErrorHandler: handleClientError,
  });
  app.addHook('onRequest', requireHost);
  app.setErrorHandler(handleError);
  app.setNotFoundHandler(handleNotFound);
  registerHealthRoutes(app);
  return app;
}
