import { describe, expect, it } from 'vitest';
import { executeQuery, silentQueryReport } from '../src/core/execute-query.js';
import type { DatasourcePolicy, DatasourceProfile } from '../src/types/datasource.js';
import { storeResolver, useDefaultQueryState } from './helpers/execute-query-state.js';
import { startWriteAcceptingMysqlServer } from './helpers/fake-mysql-server.js';
import { startServerForTest } from './helpers/mysql-row-cap-support.js';
import { fakePlugin } from './helpers/fake-plugin.js';
import { contextWith, queryRequest, setupQueryState } from './helpers/query-state.js';
import { expectFailure, expectSuccess } from './helpers/query-outcome.js';
import type { QueryOutcome } from '../src/core/query-types.js';

const WRITE = 'UPDATE effective_odds SET handicap = 1.5 WHERE id = 3';
const READ_ONLY_SESSION = 'SET SESSION transaction_read_only = 1';
const WRITABLE: DatasourcePolicy = { allowRead: true, allowMutate: true, allowedCapabilities: ['executeRead', 'executeMutate'] };
const READ_ONLY: DatasourcePolicy = { allowRead: true, allowMutate: false, allowedCapabilities: ['executeRead'] };

async function run(query: string, profile: Partial<DatasourceProfile>, allowMutate: boolean): Promise<{ outcome: QueryOutcome; sessions: string[][] }> {
  const sessions: string[][] = [];
  const server = await startServerForTest(async () => startWriteAcceptingMysqlServer({ affectedRows: 1, insertId: 0 }, sessions));
  await setupQueryState({ kind: 'mysql', connection: { host: '127.0.0.1', port: server.port, database: 'odds' }, ...profile });
  const outcome = await executeQuery(queryRequest({ query, allowMutate }), {
    ctx: contextWith(fakePlugin({ kind: 'grpc' })),
    report: silentQueryReport,
    signal: undefined,
    acquireQuerySlot: undefined,
    resolveDatasource: storeResolver,
  });
  return { outcome, sessions };
}

function sessionThatRan(sessions: string[][], query: string): string[] {
  return sessions.find((statements) => statements.includes(query)) ?? [];
}

describe('mysql writes', () => {
  useDefaultQueryState();

  it('runs a write on a datasource that allows writes when --allow-mutate is given', async () => {
    // act
    const { outcome, sessions } = await run(WRITE, { policy: WRITABLE }, true);

    // assert
    expect(expectSuccess(outcome).data).toMatchObject({ columns: ['affectedRows', 'insertId'], rows: [[1, 0]] });
    expect(sessionThatRan(sessions, WRITE)).toContain(WRITE);
    expect(sessionThatRan(sessions, WRITE)).not.toContain(READ_ONLY_SESSION);
  });

  it.each([
    ['allows writes', WRITABLE],
    ['does not allow writes', READ_ONLY],
  ])('keeps the session read-only for a read with --allow-mutate on a datasource that %s', async (_case, policy) => {
    // act
    const read = 'SELECT id FROM effective_odds WHERE id = 3';
    const { sessions } = await run(read, { policy }, true);

    // assert
    expect(sessionThatRan(sessions, read)).toContain(READ_ONLY_SESSION);
  });

  it('refuses a write without --allow-mutate and sends nothing to the server', async () => {
    // act
    const { outcome, sessions } = await run(WRITE, { policy: WRITABLE }, false);

    // assert
    expect(expectFailure(outcome).message).toContain('Mutating query detected. Re-run with --allow-mutate.');
    expect(sessions.flat()).not.toContain(WRITE);
  });

  it('refuses a write on a datasource that does not allow writes and sends nothing to the server', async () => {
    // act
    const { outcome, sessions } = await run(WRITE, { policy: READ_ONLY }, true);

    // assert
    expect(expectFailure(outcome).message).toContain("Datasource 'qa-fake' policy disallows mutate queries.");
    expect(sessions.flat()).not.toContain(WRITE);
  });

  it('refuses a write on a teleport-mysql datasource even when its profile allows writes', async () => {
    // act
    const { outcome } = await run(WRITE, { kind: 'teleport-mysql', connection: { target: 'stg-db', database: 'odds' }, policy: WRITABLE }, true);

    // assert
    expect(expectFailure(outcome).message).toContain("Plugin 'teleport-mysql' does not support capability executeMutate.");
  });
});
