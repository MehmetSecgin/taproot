import { accessDenied, badInput } from '../../core/taproot-error.js';
import { nowIso } from '../../core/time.js';
import type { QueryRequest, QueryResult, TapRootPlugin } from '../../types/plugin.js';
import { HTTP_DEFAULT_TIMEOUT_MS } from './constants.js';
import { httpDoctor } from './doctor.js';
import { fetchBounded } from './fetch.js';
import type { HttpRequest } from './fetch.js';
import { checkRequestPath } from './path.js';
import { targetOf } from './target.js';

const GET_FORM = /^(?<verb>\S+)\s+(?<path>\S+)$/u;

function assertReadOnly(request: QueryRequest): void {
  if (!request.datasource.policy.allowRead) {
    throw accessDenied(`datasource '${request.datasource.name}' disallows reads (allowRead=false).`);
  }
  if (request.capability !== 'executeRead') {
    throw badInput(`http plugin is read-only; capability '${request.capability}' refused.`);
  }
}

function requestedPath(query: string): string {
  const text = query.trim();
  const match = GET_FORM.exec(text);
  if (match === null) {
    return text;
  }
  const { verb = '', path = '' } = match.groups ?? {};
  if (verb.toUpperCase() !== 'GET') {
    throw badInput(`http verb '${verb}' not in allow-list; only GET is supported.`);
  }
  return path;
}

function headersOf(creds: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { accept: '*/*' };
  if (creds.token !== undefined && creds.token !== '') {
    headers.authorization = `Bearer ${creds.token}`;
  }
  return headers;
}

function timeoutOf(request: QueryRequest): { timeoutMs: number; signal: AbortSignal } {
  const timeoutMs = request.timeoutMs !== undefined && request.timeoutMs > 0 ? request.timeoutMs : HTTP_DEFAULT_TIMEOUT_MS;
  const signals = [AbortSignal.timeout(timeoutMs), ...(request.signal === undefined ? [] : [request.signal])];
  return { timeoutMs, signal: AbortSignal.any(signals) };
}

function buildRequest(request: QueryRequest, creds: Record<string, string>): HttpRequest & { native: string } {
  const target = targetOf(request.datasource);
  const { path, search } = checkRequestPath(requestedPath(request.query), target.prefixes);
  const url = new URL(path + search, target.origin);
  if (url.origin !== target.origin) {
    throw badInput('http request would leave the datasource host; refused.');
  }
  return { url, headers: headersOf(creds), ...timeoutOf(request), maxBytes: target.maxBodyBytes, native: `GET ${path}${search}` };
}

async function execute(request: QueryRequest, creds: Record<string, string>): Promise<QueryResult> {
  const startedAt = nowIso();
  const start = Date.now();
  assertReadOnly(request);
  const prepared = buildRequest(request, creds);
  const reply = await fetchBounded(prepared);
  return {
    datasource: request.datasource.name,
    plugin: 'http',
    capability: request.capability,
    query: { native: prepared.native },
    result: { columns: ['status', 'content_type', 'body'], rows: [[reply.status, reply.contentType, reply.body]] },
    timings: { startedAt, endedAt: nowIso(), durationMs: Date.now() - start },
    warnings: [],
    classification: 'success',
  };
}

export const httpPlugin: TapRootPlugin = {
  manifest: { name: 'http', capabilities: ['doctor', 'executeRead'] },

  doctor: httpDoctor,
  execute,
};
