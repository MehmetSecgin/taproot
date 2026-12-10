import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { DatasourceProfile } from '../src/types/datasource.js';
import type { DoctorCheck, TapRootPlugin } from '../src/types/plugin.js';

process.env.TAPROOT_CONNECTOR_CONNECT_MS = '300';
const { runDatasourceConnectors } = await import('../src/core/connector-runner.js');
const { RUNTIME_CONSTANTS } = await import('../src/core/constants.js');
const { kubectlPortforwardPlugin } = await import('../src/plugins-builtins/kubectl-portforward/index.js');

type ConnectorInput = Parameters<typeof runDatasourceConnectors>[0];

function datasource(name: string, connectors: string[] = ['fake']): DatasourceProfile {
  return {
    name,
    kind: 'mysql',
    connection: { host: '127.0.0.1', port: 3306 },
    credentialRef: `${name}:creds`,
    connectors,
    policy: { allowRead: true, allowMutate: false, allowedCapabilities: ['executeRead'], sqlWrites: 'data' },
    updatedAt: new Date().toISOString(),
  };
}

function fakeConnector(statuses: DoctorCheck['status'][]): { connect: Mock<() => Promise<DoctorCheck[]>>; pluginRegistry: Map<string, TapRootPlugin> } {
  let callCount = 0;
  const connect = vi.fn<() => Promise<DoctorCheck[]>>(async () => {
    callCount += 1;
    return [{ check: 'fake connect', status: statuses[Math.min(callCount - 1, statuses.length - 1)], detail: 'ok' }];
  });
  const plugin: TapRootPlugin = {
    manifest: { name: 'fake', capabilities: ['doctor'] },
    connect,
  };
  return { connect, pluginRegistry: new Map([['fake', plugin]]) };
}

function connectInput(profile: DatasourceProfile, pluginRegistry: Map<string, TapRootPlugin>): ConnectorInput {
  return { datasource: profile, credentialStore: { get: async (): Promise<Record<string, string>> => ({}) }, pluginRegistry, mode: 'connect' };
}

describe('connector preflight reuse', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('skips connect for a second query inside the reuse window', async () => {
    // arrange
    const { connect, pluginRegistry } = fakeConnector(['ok']);
    const input = connectInput(datasource('reuse-window'), pluginRegistry);
    await runDatasourceConnectors(input);

    // act
    const checks = await runDatasourceConnectors(input);

    // assert
    expect(connect).toHaveBeenCalledOnce();
    expect(checks).toStrictEqual([{ check: 'fake connect', status: 'ok', detail: 'ok' }]);
  });

  it('runs connect once for parallel queries', async () => {
    // arrange
    const { connect, pluginRegistry } = fakeConnector(['ok']);
    const input = connectInput(datasource('parallel'), pluginRegistry);

    // act
    const results = await Promise.all([runDatasourceConnectors(input), runDatasourceConnectors(input), runDatasourceConnectors(input)]);

    // assert
    expect(connect).toHaveBeenCalledOnce();
    expect(results.every((checks) => checks[0].status === 'ok')).toBe(true);
  });

  it('runs connect again once the reuse window has passed', async () => {
    // arrange
    vi.useFakeTimers({ toFake: ['Date'] });
    const { connect, pluginRegistry } = fakeConnector(['ok']);
    const input = connectInput(datasource('expired'), pluginRegistry);
    await runDatasourceConnectors(input);
    vi.setSystemTime(Date.now() + RUNTIME_CONSTANTS.connector.connectReuseMs + 1);

    // act
    await runDatasourceConnectors(input);

    // assert
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['connection', (profile: DatasourceProfile): DatasourceProfile => ({ ...profile, connection: { ...profile.connection, port: 4000 } })],
    ['connectors', (profile: DatasourceProfile): DatasourceProfile => ({ ...profile, connectors: ['fake', 'other'] })],
  ])('runs connect again after a change to the profile %s inside the reuse window', async (part, edit) => {
    // arrange
    const { connect, pluginRegistry } = fakeConnector(['ok']);
    const profile = datasource(`changed-${part}`);
    await runDatasourceConnectors(connectInput(profile, pluginRegistry));

    // act
    await runDatasourceConnectors(connectInput(edit(profile), pluginRegistry));

    // assert
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('retries a failed connect on the next query', async () => {
    // arrange
    const { connect, pluginRegistry } = fakeConnector(['fail', 'ok']);
    const input = connectInput(datasource('retry-after-fail'), pluginRegistry);
    const first = await runDatasourceConnectors(input);

    // act
    const second = await runDatasourceConnectors(input);

    // assert
    expect(connect).toHaveBeenCalledTimes(2);
    expect(first[0].status).toBe('fail');
    expect(second[0].status).toBe('ok');
  });

  it('runs doctor checks on every call', async () => {
    // arrange
    const doctor = vi.fn<() => Promise<DoctorCheck[]>>(async () => [{ check: 'fake status', status: 'ok', detail: 'ok' }]);
    const plugin: TapRootPlugin = { manifest: { name: 'fake', capabilities: ['doctor'] }, doctor };
    const input = { ...connectInput(datasource('doctor'), new Map([['fake', plugin]])), mode: 'doctor' as const };

    // act
    await runDatasourceConnectors(input);
    await runDatasourceConnectors(input);

    // assert
    expect(doctor).toHaveBeenCalledTimes(2);
  });
});

describe('kubectl-portforward connect', () => {
  it('fails a hung connect command at the timeout without blocking other work', async () => {
    // arrange
    let timerFired = false;
    setTimeout(() => {
      timerFired = true;
    }, 10);

    // act
    const { connect } = kubectlPortforwardPlugin;
    const checks = await connect?.({
      datasource: datasource('hung-forward', ['kubectl-portforward']),
      credentials: { connectCommand: 'sleep 5' },
    });

    // assert
    expect(checks).toStrictEqual([
      { check: 'kubectl-portforward connect', status: 'fail', detail: 'command timed out after 300ms', code: 'connector_connect_blocked' },
    ]);
    expect(timerFired).toBe(true);
  });
});
