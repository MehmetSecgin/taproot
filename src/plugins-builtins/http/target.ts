import { misconfiguredDatasource } from '../../core/taproot-error.js';
import type { DatasourceProfile } from '../../types/datasource.js';
import {
  HTTP_DEFAULT_HTTPS_PORT,
  HTTP_DEFAULT_HTTP_PORT,
  HTTP_DEFAULT_MAX_BODY_BYTES,
  HTTP_HARD_MAX_BODY_BYTES,
  PREFIX_HINT,
} from './constants.js';

export type HttpTarget = {
  origin: string;
  prefixes: string[];
  maxBodyBytes: number;
};

const INVALID_PREFIX_CHARS = /[?#\\%\s]/u;
const TRAILING_SLASHES = /\/+$/u;

function originOf(datasource: DatasourceProfile): string {
  const { host, port, ssl } = datasource.connection;
  if (host === undefined || host === '') {
    throw misconfiguredDatasource(`http datasource '${datasource.name}' has no connection.host.`);
  }
  const isSsl = ssl === true;
  const scheme = isSsl ? 'https' : 'http';
  const defaultPort = isSsl ? HTTP_DEFAULT_HTTPS_PORT : HTTP_DEFAULT_HTTP_PORT;
  try {
    return new URL(`${scheme}://${host}:${port ?? defaultPort}`).origin;
  } catch {
    throw misconfiguredDatasource(`http datasource '${datasource.name}' has an invalid host or port.`);
  }
}

function assertValidPrefix(datasource: DatasourceProfile, prefix: string): void {
  if (!prefix.startsWith('/') || prefix.includes('..') || INVALID_PREFIX_CHARS.test(prefix)) {
    throw misconfiguredDatasource(`http datasource '${datasource.name}' has an invalid path prefix '${prefix}'.`);
  }
}

function parsePrefixes(datasource: DatasourceProfile): string[] {
  const raw = datasource.resolverHints?.allowPathPrefixes ?? '';
  const prefixes = raw
    .split(',')
    .map((part) => part.trim().replace(TRAILING_SLASHES, ''))
    .filter((part) => part !== '');
  if (prefixes.length === 0) {
    throw misconfiguredDatasource(
      `http datasource '${datasource.name}' has no allowed path prefixes, so every request is refused. Add them with ${PREFIX_HINT} (comma-separated).`,
    );
  }
  for (const prefix of prefixes) {
    assertValidPrefix(datasource, prefix);
  }
  return prefixes;
}

function parseMaxBody(datasource: DatasourceProfile): number {
  const raw = datasource.resolverHints?.maxBodyBytes;
  if (raw === undefined || raw === '') {
    return HTTP_DEFAULT_MAX_BODY_BYTES;
  }
  const bytes = Number(raw);
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > HTTP_HARD_MAX_BODY_BYTES) {
    throw misconfiguredDatasource(
      `http datasource '${datasource.name}' maxBodyBytes must be an integer from 1 to ${HTTP_HARD_MAX_BODY_BYTES}.`,
    );
  }
  return bytes;
}

export function targetOf(datasource: DatasourceProfile): HttpTarget {
  return { origin: originOf(datasource), prefixes: parsePrefixes(datasource), maxBodyBytes: parseMaxBody(datasource) };
}
