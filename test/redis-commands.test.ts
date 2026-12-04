import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCAN_COUNT_MAX } from '../src/plugins-builtins/redis/command-policy.js';
import type { DatasourceProfile } from '../src/types/datasource.js';
import type { QueryRequest } from '../src/types/plugin.js';
import { testDatasource } from './helpers/datasource.js';
import { executeRedis } from './helpers/redis-execute.js';
import { stubRedisCli } from './helpers/redis-cli-stub.js';

function replyWith(rawReply: string, quotedReply: string): void {
  stubRedisCli(
    `for arg in "$@"; do\n  if [ "$arg" = "--no-raw" ]; then printf '%s' '${quotedReply}'; exit 0; fi\ndone\nprintf '%s' '${rawReply}'\n`,
  );
}

function protoRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taproot-redis-proto-'));
  fs.writeFileSync(
    path.join(dir, 'profile.proto'),
    'syntax = "proto3";\npackage taproot.test;\n\nmessage Profile {\n  string name = 1;\n}\n',
    'utf8',
  );
  return dir;
}

function read(datasource: DatasourceProfile, query: string, pluginParams?: QueryRequest['pluginParams']): QueryRequest {
  return { datasource, query, capability: 'executeRead', timeoutMs: 5000, sessionTimeZone: '+00:00', signal: undefined, pluginParams };
}

function pinned(redisCommands: string[]): DatasourceProfile {
  const datasource = testDatasource('redis', 6379, {});
  datasource.policy.redisCommands = redisCommands;
  return datasource;
}

function strict(): DatasourceProfile {
  const datasource = testDatasource('redis', 6379, {});
  datasource.policy.strictKeyspace = true;
  return datasource;
}

describe('redis commands', () => {
  it('lists key names as text when the datasource has a protoMessage hint', async () => {
    // arrange
    replyWith('user:1\nhi\n', '1) "user:1"\n2) "hi"\n');
    const datasource = testDatasource('redis', 6379, { protoRoot: protoRoot(), protoMessage: 'taproot.test.Profile' });

    // act
    const result = await executeRedis(read(datasource, 'KEYS *'), {});

    // assert
    expect(result.result.rows).toStrictEqual([['user:1'], ['hi']]);
  });

  it('runs SORT_RO as a read', async () => {
    // arrange
    replyWith('3\n7\n', '1) "3"\n2) "7"\n');

    // act
    const result = await executeRedis(read(testDatasource('redis', 6379, {}), 'SORT_RO profile:ids'), {});

    // assert
    expect(result.result.rows).toStrictEqual([['3'], ['7']]);
  });

  it('refuses KEYS without --allow-keys on a strict-keyspace datasource', async () => {
    // arrange
    replyWith('user:1\n', '1) "user:1"\n');

    // act
    const run = executeRedis(read(strict(), 'keys *'), {});

    // assert
    await expect(run).rejects.toThrow(/--allow-keys/u);
  });

  it('refuses SCAN without COUNT', async () => {
    // arrange
    replyWith('0\n', '1) "0"\n');

    // act
    const run = executeRedis(read(strict(), 'SCAN 0 MATCH user:*'), {});

    // assert
    await expect(run).rejects.toThrow(/explicit COUNT/u);
  });

  it('refuses SCAN with COUNT above the cap', async () => {
    // arrange
    replyWith('0\n', '1) "0"\n');

    // act
    const run = executeRedis(read(strict(), `SCAN 0 COUNT ${SCAN_COUNT_MAX + 1}`), {});

    // assert
    await expect(run).rejects.toThrow(/COUNT must be an integer/u);
  });

  it('refuses a query when requireDatabase is set and the database is missing', async () => {
    // arrange
    replyWith('v\n', '"v"\n');
    const datasource = testDatasource('redis', 6379, {});
    datasource.policy.requireDatabase = true;

    // act
    const run = executeRedis(read(datasource, 'GET user:1'), {});

    // assert
    await expect(run).rejects.toThrow(/MISCONFIGURED_DATASOURCE/u);
  });

  it('runs a query when requireDatabase is set and the database is given', async () => {
    // arrange
    replyWith('v\n', '"v"\n');
    const datasource = testDatasource('redis', 6379, {});
    datasource.policy.requireDatabase = true;
    datasource.connection.database = '3';

    // act
    const result = await executeRedis(read(datasource, 'GET user:1'), {});

    // assert
    expect(result.result.rows).toStrictEqual([['v']]);
  });

  it('runs KEYS on a strict-keyspace datasource with --allow-keys', async () => {
    // arrange
    replyWith('user:1\n', '1) "user:1"\n');

    // act
    const result = await executeRedis(read(strict(), 'KEYS *', { allowKeys: true }), {});

    // assert
    expect(result.result.rows).toStrictEqual([['user:1']]);
  });

  it('runs SCAN without COUNT on a default datasource', async () => {
    // arrange
    replyWith('0\n', '1) "0"\n');

    // act
    const result = await executeRedis(read(testDatasource('redis', 6379, {}), 'SCAN 0'), {});

    // assert
    expect(result.result.rows).toStrictEqual([['0']]);
  });

  it('checks the last COUNT, as Redis does', async () => {
    // arrange
    replyWith('0\n', '1) "0"\n');

    // act
    const run = executeRedis(read(strict(), `SCAN 0 COUNT 10 COUNT ${SCAN_COUNT_MAX + 1}`), {});

    // assert
    await expect(run).rejects.toThrow(/COUNT must be an integer/u);
  });

  it('accepts a MATCH pattern that is literally COUNT', async () => {
    // arrange
    replyWith('0\n', '1) "0"\n');

    // act
    const result = await executeRedis(read(strict(), 'SCAN 0 MATCH COUNT COUNT 10'), {});

    // assert
    expect(result.result.rows).toStrictEqual([['0']]);
  });

  it('runs a read command that is in policy.redisCommands', async () => {
    // arrange
    replyWith('v\n', '"v"\n');
    const datasource = pinned(['GET', 'TTL']);

    // act
    const result = await executeRedis(read(datasource, 'GET user:1'), {});

    // assert
    expect(result.result.rows).toStrictEqual([['v']]);
  });

  it('refuses a read command that is not in policy.redisCommands', async () => {
    // arrange
    replyWith('v\n', '"v"\n');
    const datasource = pinned(['GET', 'TTL']);

    // act
    const run = executeRedis(read(datasource, 'HGETALL user:1'), {});

    // assert
    await expect(run).rejects.toThrow(/not in policy\.redisCommands/u);
  });

  it('refuses KEYS when policy.redisCommands omits it, even with --allow-keys', async () => {
    // arrange
    replyWith('user:1\n', '1) "user:1"\n');
    const datasource = pinned(['GET', 'SCAN']);

    // act
    const run = executeRedis(read(datasource, 'KEYS *', { allowKeys: true }), {});

    // assert
    await expect(run).rejects.toThrow(/not in policy\.redisCommands/u);
  });

  it('refuses a mutate command even when policy.redisCommands lists it', async () => {
    // arrange
    replyWith('OK\n', 'OK\n');
    const datasource = pinned(['GET', 'SET']);

    // act
    const run = executeRedis(read(datasource, 'SET user:1 v'), {});

    // assert
    await expect(run).rejects.toThrow(/--allow-mutate|executeRead/u);
  });

  it.each(['CONFIG GET requirepass', 'CONFIG GET masterauth', 'CONFIG GET *', 'CONFIG GET maxmemory *pass*', String.raw`CONFIG GET masterau\th`])('refuses %s, which would print a secret', async (command) => {
    // arrange
    replyWith('requirepass\nhunter2\n', '1) "requirepass"\n2) "hunter2"\n');

    // act
    const run = executeRedis(read(testDatasource('redis', 6379, {}), command), {});

    // assert
    await expect(run).rejects.toThrow(/exact names of non-secret parameters/u);
  });

  it('reads one named non-secret CONFIG parameter', async () => {
    // arrange
    replyWith('maxmemory\n0\n', '1) "maxmemory"\n2) "0"\n');

    // act
    const result = await executeRedis(read(testDatasource('redis', 6379, {}), 'CONFIG GET maxmemory'), {});

    // assert
    expect(result.result.rows).toStrictEqual([['maxmemory'], ['0']]);
  });

  it('returns a stored value that starts like an error reply', async () => {
    // arrange
    replyWith('BUSY reindexing\n', '"BUSY reindexing"\n');

    // act
    const result = await executeRedis(read(testDatasource('redis', 6379, {}), 'GET job:1'), {});

    // assert
    expect(result.result.rows).toStrictEqual([['BUSY reindexing']]);
  });

  it('refuses CONFIG RESETSTAT as a read', async () => {
    // arrange
    replyWith('OK\n', 'OK\n');

    // act
    const run = executeRedis(read(testDatasource('redis', 6379, {}), 'CONFIG RESETSTAT'), {});

    // assert
    await expect(run).rejects.toThrow(/subcommand 'RESETSTAT' not in allow-list/u);
  });

  it.each(['WRONGTYPE Operation against a key holding the wrong kind of value', 'NOPERM User reader has no permissions to run the hgetall command'])(
    'fails on the error reply %s, which redis-cli signals by exit code only under -e',
    async (reply) => {
      // arrange
      stubRedisCli(`for arg in "$@"; do\n  if [ "$arg" = "-e" ]; then echo '${reply}' >&2; exit 1; fi\ndone\necho '${reply}'\n`);

      // act
      const run = executeRedis(read(testDatasource('redis', 6379, {}), 'HGETALL profile:1'), {});

      // assert
      await expect(run).rejects.toThrow(reply);
    },
  );

  it('keeps a character whose bytes arrive in two reads', async () => {
    // arrange
    stubRedisCli(String.raw`printf 'caf\303'; sleep 0.2; printf '\251\n'`);

    // act
    const result = await executeRedis(read(testDatasource('redis', 6379, {}), 'GET profile:1'), {});

    // assert
    expect(result.result.rows).toStrictEqual([['café']]);
  });
});
