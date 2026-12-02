import { describe, expect, it } from 'vitest';
import { RUNTIME_CONSTANTS } from '../src/core/constants.js';
import { redisPlugin } from '../src/plugins-builtins/redis/index.js';
import type { QueryRequest } from '../src/types/plugin.js';
import { testDatasource } from './helpers/datasource.js';
import { executeOf } from './helpers/mysql-row-cap-support.js';
import { stubRedisCli } from './helpers/redis-cli-stub.js';

const REDIS_MAX_ROWS = RUNTIME_CONSTANTS.redis.maxRows;

function read(query: string): QueryRequest {
  return {
    datasource: testDatasource('redis', 6379, {}),
    query,
    capability: 'executeRead',
    timeoutMs: 5000,
    sessionTimeZone: '+00:00',
    signal: undefined,
    pluginParams: { allowKeys: true },
  };
}

describe('redis row cap', () => {
  it('keeps the first rows up to the limit and flags the result truncated', async () => {
    // arrange
    stubRedisCli(`seq 1 ${REDIS_MAX_ROWS + 1}\n`);

    // act
    const result = await executeOf(redisPlugin)(read('KEYS *'), {});

    // assert
    expect(result.result.rows).toHaveLength(REDIS_MAX_ROWS);
    expect(result.result.truncated).toBe(true);
    expect(result.warnings).toStrictEqual([`truncated: kept ${REDIS_MAX_ROWS} of ${REDIS_MAX_ROWS + 1} rows. Narrow the pattern or raise TAPROOT_REDIS_MAX_ROWS.`]);
  });

  it('never caps SCAN pages, so a cursor walk does not skip keys', async () => {
    // arrange
    stubRedisCli(`seq 1 ${REDIS_MAX_ROWS + 1}\n`);

    // act
    const result = await executeOf(redisPlugin)(read('SCAN 0 COUNT 10'), {});

    // assert
    expect(result.result.rows).toHaveLength(REDIS_MAX_ROWS + 1);
    expect(result.result.truncated).toBe(false);
  });

  it('returns every row unflagged at the limit', async () => {
    // arrange
    stubRedisCli(`seq 1 ${REDIS_MAX_ROWS}\n`);

    // act
    const result = await executeOf(redisPlugin)(read('KEYS *'), {});

    // assert
    expect(result.result.rows).toHaveLength(REDIS_MAX_ROWS);
    expect(result.result.truncated).toBe(false);
    expect(result.warnings).toStrictEqual([]);
  });
});
