import type { FastifyInstance } from 'fastify';

/** Liveness touches no dependency: a Redis outage must not restart the process. */
export function registerHealthRoutes(app: FastifyInstance): void {
  app.get('/_gateway/health/live', () => ({ status: 'ok' }));
}
