import { accessDenied, badInput } from '../../core/taproot-error.js';
import { nowIso } from '../../core/time.js';
import type { QueryRequest, QueryResult, TapRootPlugin } from '../../types/plugin.js';
import { DEFAULT_TIMEOUT_MS, RABBITMQ_MAX_ROWS } from './constants.js';
import { rabbitmqDoctor } from './doctor.js';
import { basicAuth, originOf, vhostSegment } from './endpoint.js';
import type { RequestContext } from './http.js';
import { runVerb } from './listing.js';
import { parseVerb } from './verb.js';

function assertReadOnly(request: QueryRequest): void {
  if (!request.datasource.policy.allowRead) {
    throw accessDenied(`datasource '${request.datasource.name}' disallows reads (allowRead=false).`);
  }
  if (request.capability !== 'executeRead') {
    throw badInput(`rabbitmq plugin is read-only; capability '${request.capability}' refused.`);
  }
}

function requestContext(request: QueryRequest, creds: Record<string, string>): RequestContext {
  const timeoutMs = request.timeoutMs !== undefined && request.timeoutMs > 0 ? request.timeoutMs : DEFAULT_TIMEOUT_MS;
  const signals = [AbortSignal.timeout(timeoutMs), ...(request.signal === undefined ? [] : [request.signal])];
  return {
    origin: originOf(request.datasource),
    auth: basicAuth(creds),
    signal: AbortSignal.any(signals),
    timeoutMs,
  };
}

function truncationWarnings(total: number): string[] {
  return total > RABBITMQ_MAX_ROWS
    ? [`truncated: kept ${RABBITMQ_MAX_ROWS} of ${total} rows. Narrow with MATCH <glob>.`]
    : [];
}

async function execute(request: QueryRequest, creds: Record<string, string>): Promise<QueryResult> {
  const startedAt = nowIso();
  const start = Date.now();
  assertReadOnly(request);
  const parsed = parseVerb(request.query);
  const context = requestContext(request, creds);
  const { columns, rows, total } = await runVerb(context, vhostSegment(request.datasource), parsed);
  return {
    datasource: request.datasource.name,
    plugin: 'rabbitmq',
    capability: request.capability,
    query: { native: request.query },
    result: { columns, rows, truncated: total > RABBITMQ_MAX_ROWS },
    timings: { startedAt, endedAt: nowIso(), durationMs: Date.now() - start },
    warnings: truncationWarnings(total),
    classification: 'success',
  };
}

export const rabbitmqPlugin: TapRootPlugin = {
  manifest: { name: 'rabbitmq', capabilities: ['doctor', 'executeRead'] },

  doctor: rabbitmqDoctor,
  execute,
};
