import { describe, expect, it } from 'vitest';
import { executeQuery, silentQueryReport } from '../src/core/execute-query.js';
import type { QueryOutcome } from '../src/core/query-types.js';
import type { DatasourcePolicy, DatasourceProfile } from '../src/types/datasource.js';
import { storeResolver, useDefaultQueryState } from './helpers/execute-query-state.js';
import { startRecordingMysqlServer } from './helpers/fake-mysql-server.js';
import type { ServerAnswer } from './helpers/fake-mysql-server.js';
import { startServerForTest } from './helpers/mysql-row-cap-support.js';
import { fakePlugin } from './helpers/fake-plugin.js';
import { contextWith, queryRequest, setupQueryState } from './helpers/query-state.js';
import { expectFailure, expectSuccess } from './helpers/query-outcome.js';

const WRITE = 'UPDATE effective_odds SET handicap = 1.5 WHERE id = 3';
const READ = 'SELECT id FROM effective_odds WHERE id = 3';
const READ_ONLY_SESSION = 'SET SESSION transaction_read_only = 1';
const WRITABLE: DatasourcePolicy = { allowRead: true, allowMutate: true, allowedCapabilities: ['executeRead', 'executeMutate'] };
const READ_ONLY: DatasourcePolicy = { allowRead: true, allowMutate: false, allowedCapabilities: ['executeRead'] };
const ONE_ROW_CHANGED: ServerAnswer = { ok: { affectedRows: 1, insertId: 0 } };
const runCount = { value: 0 };

type Run = {
  query: string;
  profile: Partial<DatasourceProfile>;
  allowMutate: boolean;
  answer?: (sql: string) => ServerAnswer;
  timeoutMs?: number;
};

async function run({ query, profile, allowMutate, answer = () => ONE_ROW_CHANGED, timeoutMs = 5000 }: Run): Promise<{ outcome: QueryOutcome; sessions: string[][] }> {
  const sessions: string[][] = [];
  const server = await startServerForTest(async () => startRecordingMysqlServer(answer, sessions));
  runCount.value += 1;
  const name = profile.name ?? `qa-writes-${runCount.value}`;
  await setupQueryState({ kind: 'mysql', connection: { host: '127.0.0.1', port: server.port, database: 'odds' }, ...profile, name });
  const outcome = await executeQuery(queryRequest({ datasource: name, query, allowMutate, timeoutMs }), {
    ctx: contextWith(fakePlugin({ kind: 'grpc' })),
    report: silentQueryReport,
    signal: undefined,
    acquireQuerySlot: undefined,
    resolveDatasource: storeResolver,
  });
  return { outcome, sessions };
}

function silentOnWrite(sql: string): ServerAnswer {
  return sql === WRITE ? 'none' : ONE_ROW_CHANGED;
}

function catalogDenied(sql: string): ServerAnswer {
  return sql.includes('information_schema') ? { error: { errno: 1142, message: 'SELECT command denied' } } : ONE_ROW_CHANGED;
}

function sessionThatRan(sessions: string[][], query: string): string[] {
  return sessions.find((statements) => statements.includes(query)) ?? [];
}

describe('mysql writes', () => {
  useDefaultQueryState();

  it('runs a write on a datasource that allows writes when --allow-mutate is given', async () => {
    // act
    const { outcome, sessions } = await run({ query: WRITE, profile: { policy: WRITABLE }, allowMutate: true });

    // assert
    expect(expectSuccess(outcome).data).toMatchObject({ columns: ['affectedRows'], rows: [[1]] });
    expect(sessionThatRan(sessions, WRITE)).toContain(WRITE);
    expect(sessionThatRan(sessions, WRITE)).not.toContain(READ_ONLY_SESSION);
  });

  it('returns the id of an inserted row', async () => {
    // arrange
    const insert = 'INSERT INTO effective_odds (handicap) VALUES (1.5)';

    // act
    const { outcome } = await run({ query: insert, profile: { policy: WRITABLE }, allowMutate: true, answer: () => ({ ok: { affectedRows: 1, insertId: 42 } }) });

    // assert
    expect(expectSuccess(outcome).data).toMatchObject({ columns: ['affectedRows', 'insertId'], rows: [[1, 42]] });
  });

  it('refuses a write without --allow-mutate and sends nothing to the server', async () => {
    // act
    const { outcome, sessions } = await run({ query: WRITE, profile: { policy: WRITABLE }, allowMutate: false });

    // assert
    expect(expectFailure(outcome).message).toContain('Mutating query detected. Re-run with --allow-mutate.');
    expect(sessions.flat()).not.toContain(WRITE);
  });

  it('refuses a write on a datasource that does not allow writes and sends nothing to the server', async () => {
    // act
    const { outcome, sessions } = await run({ query: WRITE, profile: { name: 'qa-read-only', policy: READ_ONLY }, allowMutate: true });

    // assert
    expect(expectFailure(outcome).message).toContain("Datasource 'qa-read-only' policy disallows mutate queries.");
    expect(sessions.flat()).not.toContain(WRITE);
  });

  it('refuses a write on a teleport-mysql datasource even when its profile allows writes', async () => {
    // act
    const { outcome } = await run({ query: WRITE, profile: { kind: 'teleport-mysql', connection: { target: 'stg-db', database: 'odds' }, policy: WRITABLE }, allowMutate: true });

    // assert
    expect(expectFailure(outcome).message).toContain("Plugin 'teleport-mysql' does not support capability executeMutate.");
  });

  it.each([
    ['allows writes', WRITABLE],
    ['does not allow writes', READ_ONLY],
  ])('keeps the session read-only for a read with --allow-mutate on a datasource that %s', async (_case, policy) => {
    // act
    const { sessions } = await run({ query: READ, profile: { policy }, allowMutate: true });

    // assert
    expect(sessionThatRan(sessions, READ)).toContain(READ_ONLY_SESSION);
  });

  it('warns that a write cut off by the timeout may already be applied', async () => {
    // act
    const { outcome, sessions } = await run({
      query: WRITE,
      profile: { policy: WRITABLE },
      allowMutate: true,
      answer: silentOnWrite,
      timeoutMs: 300,
    });

    // assert
    expect(expectFailure(outcome)).toMatchObject({
      code: 'QUERY_TIMEOUT',
      message: 'QUERY_TIMEOUT: the write was stopped before the server answered, so it may already be applied. Check the data before running it again.',
    });
    expect(sessions.flat()).toContain(WRITE);
  });

  it('refuses a write when the table catalog cannot be loaded and sends nothing to the server', async () => {
    // act
    const { outcome, sessions } = await run({
      query: WRITE,
      profile: { name: 'qa-cold-catalog', policy: WRITABLE },
      allowMutate: true,
      answer: catalogDenied,
    });

    // assert
    expect(expectFailure(outcome).message).toBe(
      "TapRoot has no table catalog for datasource 'qa-cold-catalog', so it cannot check this write against partitioned tables. Retry once the catalog loads, or pass --allow-partition-scan to write unchecked.",
    );
    expect(sessions.flat()).not.toContain(WRITE);
  });
});
