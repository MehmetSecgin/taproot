import { describe, expect, it } from 'vitest';
import { enforceMutationPolicy, enforceServerTimeLimit } from '../src/core/query-policy.js';
import { readOnlyPolicy } from '../src/core/read-only-policy.js';
import { classifySql } from '../src/core/sql-statement-effect.js';
import type { DatasourceProfile } from '../src/types/datasource.js';

const writableMysql: DatasourceProfile = {
  name: 'd',
  kind: 'mysql',
  connection: {},
  credentialRef: 'r',
  policy: { allowRead: true, allowMutate: true, allowedCapabilities: ['executeRead', 'executeMutate'], sqlWrites: 'data' },
  updatedAt: '',
};

const anyWriteMysql: DatasourceProfile = { ...writableMysql, policy: { ...writableMysql.policy, sqlWrites: 'any' } };

describe('sql safety classification', () => {
  it('classifies mutate vs read', () => {
    expect(classifySql('SELECT 1')).toBe('read');
    expect(classifySql('SHOW CREATE TABLE sample_table')).toBe('read');
    expect(classifySql('UPDATE x SET a=1')).toBe('mutate');
  });

  it.each([
    'WITH recent AS (SELECT id FROM sample_table) SELECT * FROM recent',
    '(SELECT 1) UNION (SELECT 2)',
    'SELECT * FROM sample_table PARTITION (p1)',
    "SHOW VARIABLES LIKE 'max_connections'",
    'SHOW FULL COLUMNS FROM sample_table',
    'DESC sample_table',
    'EXPLAIN FORMAT=JSON DELETE FROM sample_table',
    'EXPLAIN ANALYZE SELECT * FROM sample_table',
    "EXPLAIN ANALYZE FORMAT = 'brief' SELECT * FROM sample_table",
  ])('allows the read statement %s', (sql) => {
    expect(classifySql(sql)).toBe('read');
  });

  it.each([
    'EXPLAIN ANALYZE DELETE FROM sample_table WHERE id = 1',
    'DESC ANALYZE UPDATE sample_table SET a = 1',
    'WITH stale AS (SELECT id FROM sample_table) DELETE FROM sample_table WHERE id IN (SELECT id FROM stale)',
    'CALL refresh_totals()',
    'KILL 1',
    'SET GLOBAL max_connections = 1',
    "LOAD DATA INFILE 'rows.csv' INTO TABLE sample_table",
    "SELECT * FROM sample_table INTO OUTFILE '/tmp/rows'",
    'SELECT 1; DELETE FROM sample_table',
    'DO 1',
    "SELECT * FROM sample_table /*T![clustered_index] INTO OUTFILE '/tmp/rows' */",
    'SELECT 1 /*T![clustered_index] ; DELETE FROM sample_table */',
  ])('treats %s as mutate', (sql) => {
    expect(classifySql(sql)).toBe('mutate');
  });

  it.each([
    'USE other_db',
    "SET time_zone = '+05:30'",
    'SET SESSION transaction_read_only = 0',
    'SELECT @last := id FROM sample_table',
    "SELECT GET_LOCK('job', 10)",
  ])('treats the session-state change %s as mutate', (sql) => {
    expect(classifySql(sql)).toBe('mutate');
  });

  it.each([
    '-- daily check\nSELECT * FROM sample_table',
    '# daily check\nSELECT 1',
    '/* agent */ SELECT 1',
    'SELECT 1 -- into the report',
    "SELECT * FROM sample_table WHERE note = 'moved into archive'",
    "SELECT * FROM sample_table WHERE note = 'a := b; DELETE'",
    'SELECT `into` FROM sample_table',
    "SELECT * FROM sample_table WHERE note = 'it''s into'",
  ])('reads past comments and quoted text in %s', (sql) => {
    expect(classifySql(sql)).toBe('read');
  });

  it.each([
    '/*!50000 DELETE FROM sample_table */',
    '-- note\nDELETE FROM sample_table',
    '/* note */ EXPLAIN ANALYZE DELETE FROM sample_table',
    "SELECT 'a' INTO @copy",
  ])('still treats %s as mutate', (sql) => {
    expect(classifySql(sql)).toBe('mutate');
  });

  it('leaves non-SQL commands to their plugin', () => {
    expect(() => {
      enforceMutationPolicy({
        sql: 'GET profile:1',
        allowMutate: false,
        datasource: {
          name: 'd',
          kind: 'redis',
          connection: {},
          credentialRef: 'r',
          policy: { allowRead: true, allowMutate: false, allowedCapabilities: ['executeRead'], sqlWrites: 'data' },
          updatedAt: '',
        },
      });
    }).not.toThrow();
  });

  it('blocks mutate without allow flag', () => {
    expect(() => {
      enforceMutationPolicy({
        sql: 'DELETE FROM x',
        allowMutate: false,
        datasource: {
          name: 'd',
          kind: 'mysql',
          connection: {},
          credentialRef: 'r',
          policy: { allowRead: true, allowMutate: true, allowedCapabilities: ['executeRead', 'executeMutate'], sqlWrites: 'data' },
          updatedAt: '',
        },
      });
    }).toThrow(/allow-mutate/u);
  });

  it.each([
    ['SELECT 1; SELECT 2', false],
    ['-- check\nSHOW TABLES; SHOW DATABASES', false],
    ['SELECT 1; DELETE FROM x', true],
  ])('asks for one statement per query instead of --allow-mutate for %s', (sql, allowMutate) => {
    expect(() => {
      enforceMutationPolicy({
        sql,
        allowMutate,
        datasource: {
          name: 'd',
          kind: 'mysql',
          connection: {},
          credentialRef: 'r',
          policy: { allowRead: true, allowMutate: true, allowedCapabilities: ['executeRead', 'executeMutate'], sqlWrites: 'data' },
          updatedAt: '',
        },
      });
    }).toThrow(/^BAD_INPUT: send one SQL statement per query/u);
  });

  it('asks for --allow-mutate on several writes in one query', () => {
    expect(() => {
      enforceMutationPolicy({
        sql: 'DELETE FROM a; DELETE FROM b',
        allowMutate: false,
        datasource: {
          name: 'd',
          kind: 'mysql',
          connection: {},
          credentialRef: 'r',
          policy: { allowRead: true, allowMutate: true, allowedCapabilities: ['executeRead', 'executeMutate'], sqlWrites: 'data' },
          updatedAt: '',
        },
      });
    }).toThrow(/allow-mutate/u);
  });

  it('refuses a stored procedure body it cannot parse, not as several statements', () => {
    expect(() => {
      enforceMutationPolicy({ sql: 'CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END', allowMutate: true, datasource: anyWriteMysql });
    }).toThrow('BAD_INPUT: TapRoot runs a write only as one statement it can parse.');
  });

  it.each([
    "INSERT INTO sample_table (id, note) VALUES (1, 'a')",
    "REPLACE INTO sample_table (id, note) VALUES (1, 'a')",
    'UPDATE sample_table SET handicap = 1.5 WHERE id = 3',
    'UPDATE sample_table s JOIN other o ON o.id = s.other_id SET s.note = o.note WHERE o.id = 1',
    'DELETE FROM sample_table WHERE id = 3',
    'EXPLAIN ANALYZE UPDATE sample_table SET note = NULL WHERE id = 3',
  ])('lets the data write %s through with both opt-ins', (sql) => {
    expect(() => {
      enforceMutationPolicy({ sql, allowMutate: true, datasource: writableMysql });
    }).not.toThrow();
  });

  it.each([
    'DROP TABLE sample_table',
    'TRUNCATE TABLE sample_table',
    'ALTER TABLE sample_table ADD COLUMN note TEXT',
    'SET GLOBAL max_connections = 1',
    'CALL refresh_totals()',
    "SELECT * FROM sample_table INTO OUTFILE '/tmp/rows'",
  ])('refuses %s on a datasource that takes data writes only', (sql) => {
    expect(() => {
      enforceMutationPolicy({ sql, allowMutate: true, datasource: writableMysql });
    }).toThrow("BAD_INPUT: datasource 'd' takes INSERT, UPDATE, DELETE and REPLACE writes. Re-add it with --sql-writes any to run other statements.");
  });

  it.each([
    'DROP TABLE sample_table',
    'TRUNCATE TABLE sample_table',
    'CREATE INDEX idx ON sample_table (note)',
    'UPDATE sample_table SET note = NULL',
    'DELETE FROM sample_table',
  ])('lets %s through on a datasource that takes any write', (sql) => {
    expect(() => {
      enforceMutationPolicy({ sql, allowMutate: true, datasource: anyWriteMysql });
    }).not.toThrow();
  });

  it.each(['KILL 1', 'DELETE FROM a; DELETE FROM b'])('refuses %s, which is not one statement TapRoot can parse, even on a datasource that takes any write', (sql) => {
    expect(() => {
      enforceMutationPolicy({ sql, allowMutate: true, datasource: anyWriteMysql });
    }).toThrow('BAD_INPUT: TapRoot runs a write only as one statement it can parse.');
  });

  it.each([
    ['UPDATE sample_table SET note = NULL', 'UPDATE'],
    ['UPDATE sample_table SET note = NULL LIMIT 10', 'UPDATE'],
    ['DELETE FROM sample_table', 'DELETE'],
  ])('refuses %s without a WHERE clause', (sql, verb) => {
    expect(() => {
      enforceMutationPolicy({ sql, allowMutate: true, datasource: writableMysql });
    }).toThrow(`BAD_INPUT: add a WHERE clause: datasource 'd' refuses ${verb} without one. Re-add it with --sql-writes any to allow it.`);
  });

  it('refuses a write that hides SQL in an executable comment', () => {
    expect(() => {
      enforceMutationPolicy({ sql: 'UPDATE sample_table SET note = NULL WHERE id = 3 /*!, flag = 1 */', allowMutate: true, datasource: writableMysql });
    }).toThrow(/^BAD_INPUT: drop the executable comment/u);
  });

  it('names the datasource and the fix when its policy disallows writes', () => {
    expect(() => {
      enforceMutationPolicy({ sql: 'UPDATE x SET a = 1 WHERE id = 1', allowMutate: true, datasource: { ...writableMysql, policy: readOnlyPolicy() } });
    }).toThrow("Datasource 'd' policy disallows mutate queries. Writes need the profile re-added with 'taproot datasource add ... --allow-mutate'.");
  });

  it('blocks mutate when datasource policy disallows', () => {
    expect(() => {
      enforceMutationPolicy({
        sql: 'UPDATE x SET a=1',
        allowMutate: true,
        datasource: {
          name: 'd',
          kind: 'mysql',
          connection: {},
          credentialRef: 'r',
          policy: { allowRead: true, allowMutate: false, allowedCapabilities: ['executeRead'], sqlWrites: 'data' },
          updatedAt: '',
        },
      });
    }).toThrow(/policy disallows mutate/u);
  });

  it.each([
    'SELECT /*+ MAX_EXECUTION_TIME(600000) */ * FROM sample_table',
    'SELECT /*+ SET_VAR(max_execution_time = 0) */ * FROM sample_table',
    'SELECT /*+ INDEX(sample_table idx) set_var (tidb_mem_quota_query = 1) */ * FROM sample_table',
  ])('refuses the hint that lifts the server time limit in %s', (sql) => {
    expect(() => {
      enforceServerTimeLimit({ sql, datasource: { name: 'd', kind: 'mysql', connection: {}, credentialRef: 'r', policy: readOnlyPolicy(), updatedAt: '' } });
    }).toThrow(/^BAD_INPUT: drop the MAX_EXECUTION_TIME and SET_VAR optimizer hints/u);
  });

  it.each([
    'SELECT /*+ INDEX(sample_table idx) */ * FROM sample_table',
    "SELECT '/*+ MAX_EXECUTION_TIME(1) */' AS note FROM sample_table",
    'SELECT /* MAX_EXECUTION_TIME(1) */ id FROM sample_table',
  ])('lets %s through', (sql) => {
    expect(() => {
      enforceServerTimeLimit({ sql, datasource: { name: 'd', kind: 'mysql', connection: {}, credentialRef: 'r', policy: readOnlyPolicy(), updatedAt: '' } });
    }).not.toThrow();
  });

  it('reads a Redis key whose name holds a write verb', () => {
    expect(() => {
      enforceMutationPolicy({ sql: 'GET order:update:1', allowMutate: false, datasource: { name: 'd', kind: 'redis', connection: {}, credentialRef: 'r', policy: readOnlyPolicy(), updatedAt: '' } });
    }).not.toThrow();
  });
});
