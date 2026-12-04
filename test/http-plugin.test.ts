import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TaprootError } from '../src/core/taproot-error.js';
import { checkRequestPath } from '../src/plugins-builtins/http/path.js';
import { httpPlugin } from '../src/plugins-builtins/http/index.js';
import type { DatasourceProfile } from '../src/types/datasource.js';
import { DoctorStatus } from '../src/types/plugin.js';
import type { QueryRequest, TapRootPlugin } from '../src/types/plugin.js';

const TOKEN_CANARY = 'canary-token-7f3a';
const PREFIXES = { allowPathPrefixes: '/api/v1' };
const BODY_LIMIT = '100';
const BODY_SIZE = 1000;
const SLOW_MS = 2000;
const SHORT_TIMEOUT_MS = 100;

type Route = (res: http.ServerResponse) => void;
type State = { hits: string[]; lastAuth: string | undefined; port: number };

const state: State = { hits: [], lastAuth: undefined, port: 0 };

function plain(status: number, body: string): Route {
  return (res) => {
    res.writeHead(status, { 'content-type': 'text/plain' });
    res.end(body);
  };
}

const ROUTES = new Map<string, Route>([
  [
    '/api/v1/redirect',
    (res): void => {
      res.writeHead(302, { location: 'http://other.example/api/v1/other?page=2' });
      res.end();
    },
  ],
  [
    '/api/v1/slow',
    (res): void => {
      setTimeout(() => {
        res.writeHead(200);
        res.end('late');
      }, SLOW_MS);
    },
  ],
  ['/api/v1/unauthorized', plain(401, 'nope')],
  ['/api/v1/big', plain(200, 'x'.repeat(BODY_SIZE))],
]);

const server = http.createServer((incoming, res) => {
  const raw = incoming.url ?? '';
  state.hits.push(raw);
  state.lastAuth = incoming.headers.authorization;
  const route = ROUTES.get(raw.split('?')[0] ?? '');
  if (route !== undefined) {
    route(res);
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, url: raw }));
});

function datasource(hints: Record<string, string> = PREFIXES, allowRead = true): DatasourceProfile {
  return {
    name: 'unit-http',
    kind: 'http',
    connection: { host: '127.0.0.1', port: state.port },
    credentialRef: 'unit-http',
    policy: { allowRead, allowMutate: false, allowedCapabilities: ['executeRead'] },
    resolverHints: hints,
    updatedAt: new Date().toISOString(),
  };
}

function request(query: string, over: Partial<QueryRequest> = {}): QueryRequest {
  return { datasource: datasource(), query, capability: 'executeRead', sessionTimeZone: 'UTC', signal: undefined, ...over };
}

function executeOf(): NonNullable<TapRootPlugin['execute']> {
  const { execute } = httpPlugin;
  if (execute === undefined) {
    throw new Error('http plugin has no execute');
  }
  return execute;
}

function doctorOf(): NonNullable<TapRootPlugin['doctor']> {
  const { doctor } = httpPlugin;
  if (doctor === undefined) {
    throw new Error('http plugin has no doctor');
  }
  return doctor;
}

async function errorOf(
  query: string,
  over: Partial<QueryRequest> = {},
  creds: Record<string, string> = {},
): Promise<{ code: string; message: string }> {
  try {
    await executeOf()(request(query, over), creds);
  } catch (error) {
    if (error instanceof TaprootError) {
      return { code: error.code, message: error.message };
    }
    return { code: 'UNTYPED', message: String(error) };
  }
  return { code: 'NO_ERROR', message: '' };
}

describe('http plugin', () => {
  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        resolve();
      });
    });
    const address = server.address();
    state.port = typeof address === 'object' && address !== null ? address.port : 0;
  });

  beforeEach(() => {
    state.hits = [];
    state.lastAuth = undefined;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });

  it('returns status, content type and body for an allowed GET, sending the bearer token', async () => {
    const result = await executeOf()(request('GET /api/v1/items?limit=2'), { token: TOKEN_CANARY });

    expect(result.result.columns).toStrictEqual(['status', 'content_type', 'body']);
    expect(result.result.rows[0]?.[0]).toBe(200);
    expect(String(result.result.rows[0]?.[2])).toContain('/api/v1/items?limit=2');
    expect(state.hits).toStrictEqual(['/api/v1/items?limit=2']);
    expect(state.lastAuth).toBe(`Bearer ${TOKEN_CANARY}`);
  });

  it('accepts a bare path as the query', async () => {
    const result = await executeOf()(request('/api/v1/items'), {});

    expect(result.query.native).toBe('GET /api/v1/items');
  });

  it('allows a path equal to a prefix or below it, and refuses a sibling that only shares the text', () => {
    expect(checkRequestPath('/api/v1', ['/api/v1']).path).toBe('/api/v1');
    expect(checkRequestPath('/api/v1/x', ['/api/v1']).path).toBe('/api/v1/x');
    expect(() => checkRequestPath('/api/v10', ['/api/v1'])).toThrow(/outside the allowed prefixes/u);
  });

  it.each([
    '/api/v1/../admin',
    '/api/v1/%2e%2e/admin',
    '/api/v1/%252e%252e/admin',
    '//evil.example/api/v1/x',
    'http://other.example/api/v1/x',
    '/api/v1/x#frag',
    '/api/v1/x y',
  ])('refuses %s before any request is made', async (path) => {
    const failure = await errorOf(`GET ${path}`);

    expect(failure.code).toBe('BAD_INPUT');
    expect(state.hits).toStrictEqual([]);
  });

  it('refuses a non-GET verb with no request made', async () => {
    const failure = await errorOf('POST /api/v1/items');

    expect(failure.code).toBe('BAD_INPUT');
    expect(state.hits).toStrictEqual([]);
  });

  it('refuses a mutate capability without any I/O', async () => {
    const failure = await errorOf('GET /api/v1/x', { capability: 'executeMutate' });

    expect(failure.code).toBe('BAD_INPUT');
    expect(state.hits).toStrictEqual([]);
  });

  it('refuses every request when the allowlist is empty and names the hint to set', async () => {
    const failure = await errorOf('GET /api/v1/x', { datasource: datasource({ allowPathPrefixes: '' }) });

    expect(failure.code).toBe('MISCONFIGURED_DATASOURCE');
    expect(failure.message).toContain('--hint allowPathPrefixes=/api/v1');
    expect(state.hits).toStrictEqual([]);
  });

  it('refuses a redirect without following it and names the Location path and query, not the host', async () => {
    const failure = await errorOf('GET /api/v1/redirect');

    expect(failure.code).toBe('BAD_INPUT');
    expect(failure.message).toContain('/api/v1/other?page=2');
    expect(failure.message).not.toContain('other.example');
    expect(state.hits).toStrictEqual(['/api/v1/redirect']);
  });

  it('refuses a body over maxBodyBytes', async () => {
    const failure = await errorOf('GET /api/v1/big', {
      datasource: datasource({ ...PREFIXES, maxBodyBytes: BODY_LIMIT }),
    });

    expect(failure.code).toBe('BAD_INPUT');
  });

  it('maps a timeout to QUERY_TIMEOUT', async () => {
    const failure = await errorOf('GET /api/v1/slow', { timeoutMs: SHORT_TIMEOUT_MS });

    expect(failure.code).toBe('QUERY_TIMEOUT');
  });

  it('maps 401 to AUTH_EXPIRED and keeps the token out of the message', async () => {
    const failure = await errorOf('GET /api/v1/unauthorized', {}, { token: TOKEN_CANARY });

    expect(failure.code).toBe('AUTH_EXPIRED');
    expect(failure.message).not.toContain(TOKEN_CANARY);
  });

  it('refuses reads on a datasource whose policy disallows them', async () => {
    const failure = await errorOf('GET /api/v1/x', { datasource: datasource(PREFIXES, false) });

    expect(failure.code).toBe('ACCESS_DENIED');
    expect(state.hits).toStrictEqual([]);
  });

  it('doctor reports config only and sends no request', async () => {
    const ok = await doctorOf()({ datasource: datasource(), credentials: {} });
    const bad = await doctorOf()({ datasource: datasource({ allowPathPrefixes: '' }), credentials: {} });

    expect(ok[0]?.status).toBe(DoctorStatus.Ok);
    expect(bad[0]?.status).toBe(DoctorStatus.Fail);
    expect(state.hits).toStrictEqual([]);
  });
});
