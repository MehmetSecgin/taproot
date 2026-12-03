import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeQuery, silentQueryReport } from '../src/core/execute-query.js';
import { readSchema } from '../src/core/schema-read.js';
import type { DoctorCheck, QueryResult, TapRootPlugin } from '../src/types/plugin.js';
import { fakePlugin, wrapExecute } from './helpers/fake-plugin.js';
import { storeResolver } from './helpers/execute-query-state.js';
import { contextWith, findDatasource, queryRequest, restoreProcessEnv, setupQueryState } from './helpers/query-state.js';

let stateRoot = '';

function useProdState(): void {
  beforeEach(async () => {
    stateRoot = await setupQueryState({ env: 'prod' });
  });
  afterEach(() => {
    restoreProcessEnv();
  });
}

function writePolicies(environmentPolicies: Record<string, { denyKinds: string[] }>): void {
  fs.writeFileSync(path.join(stateRoot, 'config', 'deterministic-config.json'), JSON.stringify({ environmentPolicies }));
}

function failureMessage(outcome: Awaited<ReturnType<typeof executeQuery>>): string {
  return outcome.ok ? '' : outcome.message;
}

function countingPlugin(): { plugin: TapRootPlugin; calls: () => number } {
  const base = fakePlugin();
  let calls = 0;
  const plugin = wrapExecute(
    { ...base, connect: async (input): Promise<DoctorCheck[]> => {
      calls += 1;
      return base.connect?.(input) ?? [];
    } },
    (inner) => async (request, credentials): Promise<QueryResult> => {
      calls += 1;
      return inner(request, credentials);
    },
  );
  return { plugin, calls: () => calls };
}

describe('environmentPolicies.denyKinds on query', () => {
  useProdState();

  it('refuses a datasource by its own env, and touches the plugin not at all', async () => {
    // arrange
    writePolicies({ prod: { denyKinds: ['fake'] } });
    const counted = countingPlugin();
    const ctx = contextWith(counted.plugin);

    // act
    const outcome = await executeQuery(queryRequest({ env: 'qa' }), { ctx, report: silentQueryReport, signal: undefined, acquireQuerySlot: undefined, resolveDatasource: storeResolver });

    // assert
    expect(outcome.ok).toBe(false);
    expect(failureMessage(outcome)).toMatch(/'prod'.*denyKinds/u);
    expect(counted.calls()).toBe(0);
  });

  it('ignores a deny set only for the env named on the request', async () => {
    // arrange
    writePolicies({ qa: { denyKinds: ['fake'] } });
    const ctx = contextWith(fakePlugin());

    // act
    const outcome = await executeQuery(queryRequest({ env: 'qa' }), { ctx, report: silentQueryReport, signal: undefined, acquireQuerySlot: undefined, resolveDatasource: storeResolver });

    // assert
    expect(outcome.ok).toBe(true);
  });

  it('runs a datasource whose kind is not in its env denyKinds', async () => {
    // arrange
    writePolicies({ prod: { denyKinds: ['kafka'] } });
    const ctx = contextWith(fakePlugin());

    // act
    const outcome = await executeQuery(queryRequest({ env: 'qa' }), { ctx, report: silentQueryReport, signal: undefined, acquireQuerySlot: undefined, resolveDatasource: storeResolver });

    // assert
    expect(outcome.ok).toBe(true);
  });
});

describe('environmentPolicies.denyKinds on schema', () => {
  useProdState();

  it('refuses a denied kind before the plugin is asked for the catalog', async () => {
    // arrange
    writePolicies({ prod: { denyKinds: ['fake'] } });
    const counted = countingPlugin();
    const ctx = contextWith(counted.plugin);

    // act
    const read = readSchema(ctx, { datasource: findDatasource(ctx, 'qa-fake'), tables: [], acquireQuerySlot: undefined });

    // assert
    await expect(read).rejects.toThrow(/denyKinds/u);
    expect(counted.calls()).toBe(0);
  });
});
