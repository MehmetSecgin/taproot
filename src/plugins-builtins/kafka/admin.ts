import type { Admin } from '@platformatic/kafka';
import { RUNTIME_CONSTANTS } from '../../core/constants.js';
import { errorText } from '../../core/error-text.js';
import { propertyOf } from '../../core/object-property.js';
import { queryTimeoutError } from '../../core/query-timeout.js';
import type { DatasourceProfile } from '../../types/datasource.js';
import type { QueryRequest } from '../../types/plugin.js';
import { KAFKA_CLIENT_ID, KAFKA_DEFAULT_PORT, KAFKA_RETRIES, KAFKA_TIMEOUT_CODE } from './constants.js';

export type CallOptions = Pick<QueryRequest, 'signal' | 'timeoutMs'>;

type AdminCall<Result> = {
  datasource: DatasourceProfile;
  creds: Record<string, string>;
  options: CallOptions;
  run: (admin: Admin) => Promise<Result>;
};

function saslOf(creds: Record<string, string>): { mechanism: 'PLAIN'; username: string; password: string } | undefined {
  const { user, password } = creds;
  if (user === undefined || user === '' || password === undefined || password === '') {
    return undefined;
  }
  return { mechanism: 'PLAIN', username: user, password };
}

async function openAdmin(datasource: DatasourceProfile, creds: Record<string, string>, timeoutMs: number | undefined): Promise<Admin> {
  const { Admin: AdminClient } = await import('@platformatic/kafka');
  const { host, port, ssl } = datasource.connection;
  const requestTimeout = timeoutMs !== undefined && timeoutMs > 0 ? timeoutMs : RUNTIME_CONSTANTS.plugin.dbConnectTimeoutMs;
  const sasl = saslOf(creds);
  return new AdminClient({
    clientId: KAFKA_CLIENT_ID,
    bootstrapBrokers: [`${host ?? '127.0.0.1'}:${port ?? KAFKA_DEFAULT_PORT}`],
    connectTimeout: RUNTIME_CONSTANTS.plugin.dbConnectTimeoutMs,
    timeout: requestTimeout,
    requestTimeout,
    retries: KAFKA_RETRIES,
    ...(ssl === true ? { tls: {} } : {}),
    ...(sasl === undefined ? {} : { sasl }),
  });
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error(errorText(signal.reason));
}

async function abortable<Result>(work: Promise<Result>, signal: AbortSignal | undefined): Promise<Result> {
  if (signal === undefined) {
    return work;
  }
  signal.throwIfAborted();
  const cleanup = new AbortController();
  const aborted = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      reject(abortReason(signal));
    }, { once: true, signal: cleanup.signal });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    cleanup.abort();
  }
}

function isTimeout(error: unknown): boolean {
  const errors = propertyOf(error, 'errors');
  return propertyOf(error, 'code') === KAFKA_TIMEOUT_CODE || (Array.isArray(errors) && errors.some((nested) => isTimeout(nested)));
}

export async function withAdmin<Result>(call: AdminCall<Result>): Promise<Result> {
  const { datasource, creds, options, run } = call;
  options.signal?.throwIfAborted();
  const admin = await openAdmin(datasource, creds, options.timeoutMs);
  try {
    return await abortable(run(admin), options.signal);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (options.timeoutMs !== undefined && options.timeoutMs > 0 && isTimeout(error)) {
      throw queryTimeoutError(options.timeoutMs);
    }
    throw error;
  } finally {
    await admin.close().catch(() => null);
  }
}
