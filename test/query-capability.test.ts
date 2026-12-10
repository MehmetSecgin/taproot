import { describe, expect, it } from 'vitest';
import { queryCapability, selectPlugin } from '../src/core/query-plugin-selection.js';
import { enforceMutationPolicy } from '../src/core/query-policy.js';
import type { DatasourcePolicy, DatasourceProfile } from '../src/types/datasource.js';
import { useDefaultQueryState } from './helpers/execute-query-state.js';
import { fakePlugin } from './helpers/fake-plugin.js';
import { contextWith } from './helpers/query-state.js';

const WRITABLE: DatasourcePolicy = { allowRead: true, allowMutate: true, allowedCapabilities: ['executeRead', 'executeMutate'], sqlWrites: 'data' };
const READ_ONLY: DatasourcePolicy = { allowRead: true, allowMutate: false, allowedCapabilities: ['executeRead'], sqlWrites: 'data' };
const SQL_WRITE = 'UPDATE t SET a = 1 WHERE id = 1';

function datasource(kind: string, policy: DatasourcePolicy): DatasourceProfile {
  return { name: 'd', kind, connection: {}, credentialRef: 'r', policy, updatedAt: '' };
}

describe('query capability', () => {
  it.each([
    { kind: 'mysql', policy: WRITABLE, query: SQL_WRITE, allowMutate: true, expected: 'executeMutate' },
    { kind: 'mysql', policy: WRITABLE, query: 'SELECT a FROM t WHERE id = 1', allowMutate: true, expected: 'executeRead' },
    { kind: 'mysql', policy: WRITABLE, query: SQL_WRITE, allowMutate: false, expected: 'executeRead' },
    { kind: 'mysql', policy: READ_ONLY, query: SQL_WRITE, allowMutate: true, expected: 'executeMutate' },
    { kind: 'teleport-mysql', policy: WRITABLE, query: SQL_WRITE, allowMutate: true, expected: 'executeMutate' },
    { kind: 'redis', policy: READ_ONLY, query: 'SET profile:1 x', allowMutate: true, expected: 'executeMutate' },
    { kind: 'redis', policy: WRITABLE, query: 'GET profile:1', allowMutate: false, expected: 'executeRead' },
  ] as const)('gives $kind the capability $expected for $query with allowMutate $allowMutate', ({ kind, policy, query, allowMutate, expected }) => {
    expect(queryCapability(datasource(kind, policy), query, allowMutate)).toBe(expected);
  });
});

describe('teleport-mysql write', () => {
  useDefaultQueryState();

  it('lets a write on a teleport-mysql datasource that allows writes past plugin selection and the guards', () => {
    // arrange
    const teleport = datasource('teleport-mysql', WRITABLE);

    // act
    const selection = selectPlugin(contextWith(fakePlugin({ kind: 'grpc' })), teleport, queryCapability(teleport, SQL_WRITE, true));

    // assert
    expect(selection).toMatchObject({ pluginName: 'teleport-mysql' });
    expect(() => {
      enforceMutationPolicy({ sql: SQL_WRITE, allowMutate: true, datasource: teleport });
    }).not.toThrow();
  });
});
