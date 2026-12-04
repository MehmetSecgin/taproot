import { nonEmptyOr } from '../../core/text-presence.js';
import { misconfiguredDatasource } from '../../core/taproot-error.js';
import type { DatasourceProfile } from '../../types/datasource.js';
import { RABBITMQ_DEFAULT_PORT } from './constants.js';

export function originOf(datasource: DatasourceProfile): string {
  const { host, port, ssl } = datasource.connection;
  if (host === undefined || host === '') {
    throw misconfiguredDatasource(`rabbitmq datasource '${datasource.name}' has no connection.host.`);
  }
  const scheme = ssl === true ? 'https' : 'http';
  try {
    return new URL(`${scheme}://${host}:${port ?? RABBITMQ_DEFAULT_PORT}`).origin;
  } catch {
    throw misconfiguredDatasource(`rabbitmq datasource '${datasource.name}' has an invalid host or port.`);
  }
}

export function vhostSegment(datasource: DatasourceProfile): string {
  return encodeURIComponent(nonEmptyOr(datasource.resolverHints?.vhost, '/'));
}

export function basicAuth(creds: Record<string, string>): string | undefined {
  const { user, password } = creds;
  if (user === undefined && password === undefined) {
    return undefined;
  }
  return `Basic ${Buffer.from(`${user ?? ''}:${password ?? ''}`).toString('base64')}`;
}
