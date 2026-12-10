import path from 'node:path';
import { buildContext } from '../../src/core/app.js';
import { builtinPlugins } from '../../src/plugins-builtins/index.js';
import type { AppContext } from '../../src/core/app.js';
import type { QueryExecutionRequest } from '../../src/core/query-types.js';
import { CredentialStore } from '../../src/store/credentials.js';
import { DatasourceStore } from '../../src/store/datasources.js';
import type { DatasourceProfile } from '../../src/types/datasource.js';
import type { TapRootPlugin } from '../../src/types/plugin.js';
import { tempStateRoot } from './state-root.js';

const savedEnv = {
  TAPROOT_STATE_ROOT: process.env.TAPROOT_STATE_ROOT,
  TAPROOT_MASTER_KEY: process.env.TAPROOT_MASTER_KEY,
  NODE_ENV: process.env.NODE_ENV,
};

export async function setupQueryState(overrides: Partial<DatasourceProfile> = {}): Promise<string> {
  const { stateRoot, configDir } = tempStateRoot();
  process.env.TAPROOT_STATE_ROOT = stateRoot;
  process.env.TAPROOT_MASTER_KEY = 'test-master-key';
  process.env.NODE_ENV = 'test';
  const dsStore = new DatasourceStore(path.join(configDir, 'datasources.json'));
  dsStore.save({
    name: 'qa-fake',
    kind: 'fake',
    env: 'qa',
    service: 'fake',
    tags: [],
    connection: { host: '127.0.0.1', port: 1, database: 'fake' },
    credentialRef: 'qa:fake',
    policy: { allowRead: true, allowMutate: false, allowedCapabilities: ['executeRead'], sqlWrites: 'data' },
    updatedAt: new Date().toISOString(),
    ...overrides,
  });
  const creds = new CredentialStore(path.join(configDir, 'credentials.json.enc'), true);
  await creds.set('qa:fake', { user: 'x', password: 'x' });
  return stateRoot;
}

export function restoreProcessEnv(): void {
  process.env.TAPROOT_STATE_ROOT = savedEnv.TAPROOT_STATE_ROOT;
  process.env.TAPROOT_MASTER_KEY = savedEnv.TAPROOT_MASTER_KEY;
  process.env.NODE_ENV = savedEnv.NODE_ENV;
}

export function contextWith(plugin: TapRootPlugin): AppContext {
  return buildContext({ kbDir: undefined, verbose: false, plugins: [...builtinPlugins(), plugin], useKeychain: true });
}

export function queryRequest(overrides: Partial<QueryExecutionRequest> = {}): QueryExecutionRequest {
  return {
    datasource: 'qa-fake',
    env: 'qa',
    namespace: '',
    service: 'fake',
    query: 'SELECT 1 AS ok',
    params: [],
    allowDiscovery: false,
    allowMutate: false,
    allowPartitionScan: false,
    explain: false,
    rowsObject: false,
    jsonExtract: [],
    allowFlush: false,
    allowKeys: false,
    skipProtoValidate: false,
    timeoutMs: 5000,
    maxRows: undefined,
    ...overrides,
  };
}

export function findDatasource(ctx: AppContext, name: string): DatasourceProfile {
  const datasource = ctx.datasourceStore.get(name);
  if (datasource === undefined) {
    throw new Error(`datasource ${name} is not saved`);
  }
  return datasource;
}
