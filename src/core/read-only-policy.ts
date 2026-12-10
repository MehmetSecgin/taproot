import { SqlWrites } from '../types/datasource.js';
import type { DatasourcePolicy } from '../types/datasource.js';

export function readOnlyPolicy(): DatasourcePolicy {
  return { allowRead: true, allowMutate: false, allowedCapabilities: ['executeRead'], sqlWrites: SqlWrites.Data };
}
