import { errorText } from '../../core/error-text.js';
import { propertyOf } from '../../core/object-property.js';
import { queryTimeoutError } from '../../core/query-timeout.js';
import { HTTP_NOT_FOUND } from './constants.js';
import { TaprootError, accessDenied, badInput, connectivity } from '../../core/taproot-error.js';

const BYTES_PER_KIB = 1024;
const MAX_BODY_BYTES = BYTES_PER_KIB * BYTES_PER_KIB;
const HTTP_REDIRECT_MIN = 300;
const HTTP_CLIENT_ERROR_MIN = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;

export type RequestContext = {
  origin: string;
  auth: string | undefined;
  signal: AbortSignal;
  timeoutMs: number;
};

export type JsonReply = { status: number; json: unknown };

function isTimeout(signal: AbortSignal): boolean {
  return signal.aborted && propertyOf(signal.reason, 'name') === 'TimeoutError';
}

function oversized(): TaprootError {
  return badInput(`rabbitmq response exceeds ${MAX_BODY_BYTES} bytes; refused.`);
}

function buildUrl(context: RequestContext, path: string): URL {
  const url = new URL(path, context.origin);
  if (url.origin !== context.origin) {
    throw badInput('rabbitmq request would leave the datasource host; refused.');
  }
  return url;
}

async function discardBody(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => null);
}

function rethrowFetchError(context: RequestContext, error: unknown): never {
  if (isTimeout(context.signal)) {
    throw queryTimeoutError(context.timeoutMs);
  }
  if (context.signal.aborted) {
    throw error;
  }
  throw connectivity(`rabbitmq management request failed: ${errorText(error)}`);
}

async function send(context: RequestContext, url: URL): Promise<Response> {
  const headers = new Headers({ accept: 'application/json' });
  if (context.auth !== undefined) {
    headers.set('authorization', context.auth);
  }
  try {
    return await fetch(url, { method: 'GET', headers, redirect: 'manual', signal: context.signal });
  } catch (error) {
    return rethrowFetchError(context, error);
  }
}

function statusFailure(status: number): TaprootError | undefined {
  if (status >= HTTP_REDIRECT_MIN && status < HTTP_CLIENT_ERROR_MIN) {
    return badInput(`rabbitmq redirect refused (HTTP ${status}); the plugin does not follow redirects.`);
  }
  if (status === HTTP_UNAUTHORIZED) {
    return new TaprootError('AUTH_EXPIRED', 'rabbitmq management API returned 401; check the datasource credentials.');
  }
  if (status === HTTP_FORBIDDEN) {
    return accessDenied('rabbitmq management API returned 403 for this resource.');
  }
  return undefined;
}

async function earlyReply(res: Response): Promise<JsonReply | undefined> {
  const failure = statusFailure(res.status);
  if (failure === undefined && res.status !== HTTP_NOT_FOUND) {
    return undefined;
  }
  await discardBody(res);
  if (failure !== undefined) {
    throw failure;
  }
  return { status: res.status, json: undefined };
}

async function readText(context: RequestContext, res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    await discardBody(res);
    throw oversized();
  }
  try {
    return await res.text();
  } catch (error) {
    return rethrowFetchError(context, error);
  }
}

function parseJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    throw badInput('rabbitmq management API returned a non-JSON body; check that the port is the management port.');
  }
}

export async function getJson(context: RequestContext, path: string): Promise<JsonReply> {
  const res = await send(context, buildUrl(context, path));
  const early = await earlyReply(res);
  if (early !== undefined) {
    return early;
  }
  const text = await readText(context, res);
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    throw oversized();
  }
  if (!res.ok) {
    throw new Error(`rabbitmq management API returned HTTP ${res.status}`);
  }
  return { status: res.status, json: parseJson(text) };
}
