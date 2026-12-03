import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DatasourceStore } from '../src/store/datasources.js';
import type { DatasourceProfile } from '../src/types/datasource.js';
import { testDatasource } from './helpers/datasource.js';
import { parseJson } from './helpers/parse-json.js';
import { runCli } from './helpers/cli.js';
import { tempStateRoot } from './helpers/state-root.js';
import { executeRedis } from './helpers/redis-execute.js';
import { stubRedisCli } from './helpers/redis-cli-stub.js';

function profileWith(redisCommands: string[]): DatasourceProfile {
  const datasource = testDatasource('redis', 6379, {});
  datasource.policy.redisCommands = redisCommands;
  return datasource;
}

describe('policy.redisCommands is kept by the datasource store', () => {
  it('keeps the allowlist when a profile is saved and loaded again', () => {
    // arrange
    const { configDir } = tempStateRoot();
    const file = path.join(configDir, 'datasources.json');
    new DatasourceStore(file).save(profileWith(['GET', 'TTL']));

    // act
    const loaded = new DatasourceStore(file).get('unit-redis');

    // assert
    expect(loaded?.policy.redisCommands).toStrictEqual(['GET', 'TTL']);
  });

  it('keeps the allowlist through datasource add', () => {
    // arrange
    const { stateRoot } = tempStateRoot();
    const env = { TAPROOT_STATE_ROOT: stateRoot, TAPROOT_MASTER_KEY: 'test-key' };
    runCli(['datasource', 'add', '--name', 'qa-pinned', '--kind', 'redis', '--env', 'qa', '--service', 'pinned', '--host', '127.0.0.1', '--port', '6379', '--redis-commands', 'get,ttl'], env);

    // act
    const shown = parseJson(runCli(['datasource', 'show', 'qa-pinned'], env).stdout);

    // assert
    expect(shown).toMatchObject({ data: { policy: { redisCommands: ['GET', 'TTL'] } } });
  });

  it('names the allowed verbs when refusing an unlisted read', async () => {
    // arrange
    stubRedisCli('printf "v\\n"\n');
    const datasource = profileWith(['GET', 'TTL']);

    // act
    const run = executeRedis({ datasource, query: 'HGETALL user:1', capability: 'executeRead', timeoutMs: 5000, sessionTimeZone: '+00:00', signal: undefined }, {});

    // assert
    await expect(run).rejects.toThrow(/allowed: GET, TTL/u);
  });
});
