import type { AppContext } from './app.js';
import { DoctorStatus } from '../types/plugin.js';
import type { DoctorCheck } from '../types/plugin.js';
import type { DatasourceProfile } from '../types/datasource.js';

export function deniedKindCheck(ctx: Pick<AppContext, 'runtimeConfigStore'>, datasource: DatasourceProfile): DoctorCheck | undefined {
  if (!ctx.runtimeConfigStore.environmentPolicy(datasource.env).denyKinds.includes(datasource.kind)) {
    return undefined;
  }
  return {
    check: 'environment policy',
    status: DoctorStatus.Fail,
    detail: `kind '${datasource.kind}' is denied in environment '${datasource.env}' by environmentPolicies.denyKinds; nothing was contacted`,
  };
}
