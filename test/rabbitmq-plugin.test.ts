import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RABBITMQ_MAX_ROWS } from '../src/plugins-builtins/rabbitmq/constants.js';
import { rabbitmqPlugin } from '../src/plugins-builtins/rabbitmq/index.js';
import { globToRegExp, parseVerb } from '../src/plugins-builtins/rabbitmq/verb.js';
import { TaprootError } from '../src/core/taproot-error.js';
import type { DatasourceProfile } from '../src/types/datasource.js';
import { DoctorStatus } from '../src/types/plugin.js';
import type { QueryRequest, TapRootPlugin } from '../src/types/plugin.js';

const PASSWORD_CANARY = 'canary-pass-91c2';
const CREDS = { user: 'reader', password: PASSWORD_CANARY };
const QUEUE_COLUMNS = ['name', 'messages', 'messages_ready', 'messages_unacknowledged', 'consumers', 'state'];
const BODY_CAP_TEST_BYTES = 2 * 1024 * 1024;
const QUEUES = [
  { name: 'orders.created', messages: 5, messages_ready: 3, messages_unacknowledged: 2, consumers: 1, state: 'running' },
  { name: 'orders.paid', messages: 0, messages_ready: 0, messages_unacknowledged: 0, consumers: 0, state: 'idle' },
  { name: 'billing.retry', messages: 9, messages_ready: 9, messages_unacknowledged: 0, consumers: 2, state: 'running' },
];
const MANY_QUEUES = Array.from({ length: RABBITMQ_MAX_ROWS + 5 }, (_unused, index) => ({ name: `queue-${index}` }));
const BINDINGS = [
  { source: '', routing_key: 'orders.created', arguments: {} },
  { source: 'events', routing_key: 'order.#', arguments: { 'x-match': 'any' } },
];

type Route = (res: http.ServerResponse) => void;
type State = { hits: string[]; lastAuth: string | undefined; port: number };

const state: State = { hits: [], lastAuth: undefined, port: 0 };

function reply(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function replyWith(status: number, body: unknown): Route {
  return (res) => {
    reply(res, status, body);
  };
}

const NOT_FOUND = replyWith(404, { error: 'Object Not Found' });

const ROUTES = new Map<string, Route>([
  ['/api/whoami', replyWith(200, { name: 'reader' })],
  ['/api/vhosts/%2F', replyWith(200, { name: '/' })],
  ['/api/queues/%2F', replyWith(200, QUEUES)],
  ['/api/queues/nope', replyWith(404, '')],
  ['/api/queues/many', replyWith(200, MANY_QUEUES)],
  ['/api/queues/%2F/orders.created', replyWith(200, QUEUES[0])],
  ['/api/queues/%2F/orders.created/bindings', replyWith(200, BINDINGS)],
  ['/api/queues/%2F/locked', replyWith(401, { error: 'Unauthorized' })],
  ['/api/queues/%2F/forbidden', replyWith(403, { error: 'Forbidden' })],
  [
    '/api/queues/%2F/moved',
    (res): void => {
      res.writeHead(302, { location: '/api/queues/%2F/orders.paid' });
      res.end();
    },
  ],
  [
    '/api/queues/%2F/huge',
    (res): void => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(BODY_CAP_TEST_BYTES) });
      res.end('x'.repeat(BODY_CAP_TEST_BYTES));
    },
  ],
  [
    '/api/queues/%2F/slow',
    (res): void => {
      setTimeout(() => {
        reply(res, 200, QUEUES[0]);
      }, 2000);
    },
  ],
]);

const server = http.createServer((incoming, res) => {
  const raw = incoming.url ?? '';
  state.hits.push(raw);
  state.lastAuth = incoming.headers.authorization;
  const route = ROUTES.get(raw.split('?')[0] ?? '') ?? NOT_FOUND;
  route(res);
});

function datasource(allowRead = true, hints: Record<string, string> = {}): DatasourceProfile {
  return {
    name: 'unit-rabbitmq',
    kind: 'rabbitmq',
    connection: { host: '127.0.0.1', port: state.port },
    credentialRef: 'unit-rabbitmq',
    policy: { allowRead, allowMutate: false, allowedCapabilities: ['executeRead'] },
    resolverHints: hints,
    updatedAt: new Date().toISOString(),
  };
}

function request(query: string, over: Partial<QueryRequest> = {}): QueryRequest {
  return { datasource: datasource(), query, capability: 'executeRead', sessionTimeZone: 'UTC', signal: undefined, ...over };
}

function executeOf(): NonNullable<TapRootPlugin['execute']> {
  const { execute } = rabbitmqPlugin;
  if (execute === undefined) {
    throw new Error('rabbitmq plugin has no execute');
  }
  return execute;
}

function doctorOf(): NonNullable<TapRootPlugin['doctor']> {
  const { doctor } = rabbitmqPlugin;
  if (doctor === undefined) {
    throw new Error('rabbitmq plugin has no doctor');
  }
  return doctor;
}

async function run(query: string, over: Partial<QueryRequest> = {}): ReturnType<NonNullable<TapRootPlugin['execute']>> {
  return executeOf()(request(query, over), CREDS);
}

async function errorOf(query: string, over: Partial<QueryRequest> = {}): Promise<{ code: string; message: string }> {
  try {
    await run(query, over);
  } catch (error) {
    if (error instanceof TaprootError) {
      return { code: error.code, message: error.message };
    }
    return { code: 'UNTYPED', message: String(error) };
  }
  return { code: 'NO_ERROR', message: '' };
}

describe('rabbitmq plugin', () => {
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

  it('lists queues for the vhost, filtering the glob in memory and sending basic auth', async () => {
    const result = await run('queues MATCH orders.*');

    expect(result.result.columns).toStrictEqual(QUEUE_COLUMNS);
    expect(result.result.rows.map((row) => row[0])).toStrictEqual(['orders.created', 'orders.paid']);
    expect(result.result.rows[0]?.[1]).toBe(5);
    expect(state.hits).toStrictEqual([`/api/queues/%2F?columns=${QUEUE_COLUMNS.join(',')}`]);
    expect(state.lastAuth).toBe(`Basic ${Buffer.from(`reader:${PASSWORD_CANARY}`).toString('base64')}`);
  });

  it('fails on a vhost that does not exist instead of returning an empty list', async () => {
    const failure = await errorOf('queues', { datasource: datasource(true, { vhost: 'nope' }) });

    expect(failure.message).toMatch(/vhost not found/u);
  });

  it('returns one queue depth row, encoding the name in the path', async () => {
    const result = await run('queue orders.created');

    expect(result.result.columns).toStrictEqual(QUEUE_COLUMNS.slice(1));
    expect(result.result.rows).toStrictEqual([[5, 3, 2, 1, 'running']]);
    expect(state.hits).toStrictEqual(['/api/queues/%2F/orders.created']);
  });

  it('lists bindings with the default exchange shown as (default) and arguments as a flag', async () => {
    const result = await run('bindings orders.created');

    expect(result.result.columns).toStrictEqual(['exchange', 'routing_key', 'arguments_present']);
    expect(result.result.rows).toStrictEqual([
      ['(default)', 'orders.created', false],
      ['events', 'order.#', true],
    ]);
  });

  it.each(['purge orders.created', 'get orders.created', 'publish orders.created', 'queues extra', 'queue'])(
    'refuses %s before any request is made',
    async (query) => {
      const failure = await errorOf(query);

      expect(failure.code).toBe('BAD_INPUT');
      expect(state.hits).toStrictEqual([]);
    },
  );

  it('refuses a mutate capability without I/O', async () => {
    const failure = await errorOf('queues', { capability: 'executeMutate' });

    expect(failure.code).toBe('BAD_INPUT');
    expect(state.hits).toStrictEqual([]);
  });

  it('keeps a hostile queue name inside one path segment', async () => {
    const failure = await errorOf('queue ../../api/whoami');

    expect(failure.code).toBe('BAD_INPUT');
    expect(state.hits).toStrictEqual(['/api/queues/%2F/..%2F..%2Fapi%2Fwhoami']);
  });

  it('maps an unknown queue to BAD_INPUT', async () => {
    const failure = await errorOf('queue gone');

    expect(failure.code).toBe('BAD_INPUT');
    expect(failure.message).toContain("queue 'gone' not found");
  });

  it('maps 401 to AUTH_EXPIRED without echoing the password', async () => {
    const failure = await errorOf('queue locked');

    expect(failure.code).toBe('AUTH_EXPIRED');
    expect(failure.message).not.toContain(PASSWORD_CANARY);
  });

  it('maps 403 to ACCESS_DENIED', async () => {
    const failure = await errorOf('queue forbidden');

    expect(failure.code).toBe('ACCESS_DENIED');
  });

  it('refuses a redirect and does not follow it', async () => {
    const failure = await errorOf('queue moved');

    expect(failure.code).toBe('BAD_INPUT');
    expect(state.hits).toStrictEqual(['/api/queues/%2F/moved']);
  });

  it('refuses a response over the body cap', async () => {
    const failure = await errorOf('queue huge');

    expect(failure.code).toBe('BAD_INPUT');
  });

  it('maps a timeout to QUERY_TIMEOUT', async () => {
    const failure = await errorOf('queue slow', { timeoutMs: 100 });

    expect(failure.code).toBe('QUERY_TIMEOUT');
  });

  it('refuses reads when the datasource policy disallows them', async () => {
    const failure = await errorOf('queues', { datasource: datasource(false) });

    expect(failure.code).toBe('ACCESS_DENIED');
    expect(state.hits).toStrictEqual([]);
  });

  it('caps queue rows at the row limit and sets the truncated warning', async () => {
    const result = await run('queues', { datasource: datasource(true, { vhost: 'many' }) });

    expect(result.result.rows).toHaveLength(RABBITMQ_MAX_ROWS);
    expect(result.result.truncated).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/kept 200 of \d+ rows.*MATCH/u);
  });

  it('matches globs by whole name only', () => {
    const pattern = globToRegExp('q*');

    expect(pattern.test('q1')).toBe(true);
    expect(pattern.test('xq1')).toBe(false);
  });

  it('parses verbs strictly', () => {
    expect(parseVerb('queues')).toStrictEqual({ verb: 'queues' });
    expect(parseVerb('queues MATCH a*')).toStrictEqual({ verb: 'queues', glob: 'a*' });
    expect(() => parseVerb('queues MATCH')).toThrow(TaprootError);
  });

  it('doctor checks whoami and vhost and sends no message read', async () => {
    const ok = await doctorOf()({ datasource: datasource(), credentials: CREDS });
    const missing = await doctorOf()({ datasource: datasource(true, { vhost: 'nope' }), credentials: CREDS });

    expect(ok[0]?.status).toBe(DoctorStatus.Ok);
    expect(missing[0]?.status).toBe(DoctorStatus.Fail);
    expect(state.hits.some((hit) => /\/get|publish/u.test(hit))).toBe(false);
  });
});
