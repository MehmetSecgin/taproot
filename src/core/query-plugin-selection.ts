import type { AppContext } from './app.js';
import { SQL_DATASOURCE_KINDS } from '../types/datasource.js';
import type { DatasourceProfile } from '../types/datasource.js';
import type { QueryRequest, TapRootPlugin } from '../types/plugin.js';
import { classifySql } from './sql-statement-effect.js';

type PluginSelection = { pluginName: string; execute: NonNullable<TapRootPlugin['execute']> } | { refusal: string };

export function queryCapability(datasource: DatasourceProfile, query: string, allowMutate: boolean): QueryRequest['capability'] {
  if (!allowMutate) {
    return 'executeRead';
  }
  if (!SQL_DATASOURCE_KINDS.has(datasource.kind)) {
    return 'executeMutate';
  }
  return datasource.policy.allowMutate && classifySql(query) === 'mutate' ? 'executeMutate' : 'executeRead';
}

export function selectPlugin(ctx: AppContext, datasource: DatasourceProfile, capability: QueryRequest['capability']): PluginSelection {
  const plugin = ctx.pluginRegistry.get(datasource.kind);
  if (!plugin?.execute) {
    return { refusal: `No execute-capable plugin for datasource kind '${datasource.kind}'.` };
  }
  if (!plugin.manifest.capabilities.includes(capability)) {
    return { refusal: `Plugin '${plugin.manifest.name}' does not support capability ${capability}.` };
  }
  return { pluginName: plugin.manifest.name, execute: plugin.execute };
}

