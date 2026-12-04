import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { outputCheckNamed } from './helpers/cli-contract-envelopes.js';
import { runCli } from './helpers/cli.js';
import { tempStateRoot } from './helpers/state-root.js';

function connection(target: string): Record<string, string> {
  return {
    env: 'qa',
    namespace: 'develop',
    engine: 'mysql',
    database: target,
    db_user: 'reader',
    access_method: 'kubectl-portforward',
    k8s_context: 'cluster-ctx',
    target,
    status: 'active',
    verified_at_utc: '2026-03-01T00:00:00Z',
  };
}

function setupState(services = [
  { service: 'profile', connections: [connection('profile-db')] },
  { service: 'address', connections: [connection('address-db')] },
]): { stateRoot: string; env: Record<string, string> } {
  const { stateRoot } = tempStateRoot();
  const kbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taproot-kubectl-portforward-kb-'));
  fs.writeFileSync(path.join(kbDir, 'services.json'), JSON.stringify(services));
  return {
    stateRoot,
    env: {
      TAPROOT_STATE_ROOT: stateRoot,
      TAPROOT_MASTER_KEY: 'test-key',
      TAPROOT_NO_KEYCHAIN: '1',
      TAPROOT_FORCE_DIRECT: '1',
      TAPROOT_KB_DIR: kbDir,
    },
  };
}

const savedConnectionSchema = z.object({ port: z.number() });
const savedDatasourcesSchema = z.array(z.object({ service: z.string(), connection: savedConnectionSchema }));

function savedPort(stateRoot: string, service: string): number {
  const datasourcesFile = path.join(stateRoot, 'config', 'datasources.json');
  const datasourcesText = fs.readFileSync(datasourcesFile, 'utf8');
  const datasources = savedDatasourcesSchema.parse(JSON.parse(datasourcesText));
  const saved = datasources.find((datasource) => datasource.service === service);
  if (saved === undefined) {
    throw new Error(`no saved datasource for service ${service}`);
  }
  return saved.connection.port;
}

const listeners: ReturnType<typeof spawn>[] = [];

async function fakeForward(port: number, forwardArgs: string): Promise<void> {
  const script = `require('net').createServer((socket) => socket.destroy()).listen(${port}, '127.0.0.1', () => console.log('up'))`;
  const listener = spawn(process.execPath, ['-e', script, '--', ...forwardArgs.split(' ')], { stdio: ['ignore', 'pipe', 'inherit'] });
  listeners.push(listener);
  await once(listener.stdout, 'data');
}

function portforwardStatus(service: string, env: Record<string, string>): string {
  const out = runCli(['doctor', '--env', 'qa', '--service', service], env);
  const check = outputCheckNamed(out.stdout, 'kubectl-portforward status');
  if (check === undefined) {
    throw new Error(`doctor reported no kubectl-portforward status check for ${service}`);
  }
  return check.status;
}

describe('kubectl-portforward profiles', () => {
  afterEach(() => {
    for (const listener of listeners.splice(0)) {
      listener.kill();
    }
  });

  it('give two services in one env different local ports', () => {
    // arrange
    const { stateRoot, env } = setupState();

    // act
    runCli(['init', 'datasource', '--env', 'qa', '--service', 'profile'], env);
    runCli(['init', 'datasource', '--env', 'qa', '--service', 'address'], env);

    // assert
    expect(savedPort(stateRoot, 'profile')).not.toBe(savedPort(stateRoot, 'address'));
  });

  it('count a listener as up only when it forwards their own target', async () => {
    // arrange
    const { stateRoot, env } = setupState();
    expect(runCli(['init', 'datasource', '--env', 'qa', '--service', 'profile'], env).status).toBe(0);
    expect(runCli(['init', 'datasource', '--env', 'qa', '--service', 'address'], env).status).toBe(0);
    const profilePort = savedPort(stateRoot, 'profile');
    const addressPort = savedPort(stateRoot, 'address');
    await fakeForward(profilePort, `--context cluster-ctx -n develop port-forward svc/profile-db ${profilePort}:4000`);
    await fakeForward(addressPort, `--context cluster-ctx -n develop port-forward svc/profile-db ${addressPort}:4000`);

    // act
    const profileStatus = portforwardStatus('profile', env);
    const addressStatus = portforwardStatus('address', env);

    // assert
    expect(profileStatus).toBe('ok');
    expect(addressStatus).toBe('warn');
  });

  it('refuse a KB value that would run as shell code', () => {
    // arrange
    const canaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taproot-kubectl-portforward-canary-'));
    const canary = path.join(canaryDir, 'ran');
    const { env } = setupState([{ service: 'profile', connections: [{ ...connection('profile-db'), k8s_context: `cluster-ctx;touch ${canary}` }] }]);

    // act
    const init = runCli(['init', 'datasource', '--env', 'qa', '--service', 'profile'], env);
    runCli(['doctor', '--env', 'qa', '--service', 'profile'], env);

    // assert
    expect(init.stdout).toMatch(/k8s_context .* holds characters TapRoot will not put in a shell command/u);
    expect(fs.existsSync(canary)).toBe(false);
  });

  it('log the port-forward under the state root', () => {
    // arrange
    const { stateRoot, env } = setupState();
    runCli(['init', 'datasource', '--env', 'qa', '--service', 'profile'], env);

    // act
    const shown = runCli(['creds', 'show', '--ref', 'kpf:qa:develop:profile'], env);

    // assert
    expect(shown.stdout).toContain(`'${path.join(stateRoot, 'cache', 'portforward-qa-profile.log')}'`);
    expect(shown.stdout).not.toContain('/tmp/taproot-pf-');
  });
});
