import { errorText } from '../../core/error-text.js';
import { propertyOf } from '../../core/object-property.js';
import { queryTimeoutError } from '../../core/query-timeout.js';
import { TaprootError, accessDenied, badInput, connectivity } from '../../core/taproot-error.js';
import { HTTP_CLIENT_ERROR_MIN, HTTP_FORBIDDEN, HTTP_REDIRECT_MIN, HTTP_UNAUTHORIZED } from './constants.js';

export type HttpRequest = {
  url: URL;
  headers: Record<string, string>;
  signal: AbortSignal;
  timeoutMs: number;
  maxBytes: number;
};

export type HttpReply = { status: number; contentType: string; body: string };

function isTimeout(signal: AbortSignal): boolean {
  return signal.aborted && propertyOf(signal.reason, 'name') === 'TimeoutError';
}

function oversized(maxBytes: number): TaprootError {
  return badInput(`http response exceeds maxBodyBytes (${maxBytes}); raise it with --hint maxBodyBytes=<n>.`);
}

async function discardBody(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => null);
}

function rethrowFetchError(request: HttpRequest, error: unknown): never {
  if (isTimeout(request.signal)) {
    throw queryTimeoutError(request.timeoutMs);
  }
  if (request.signal.aborted) {
    throw error;
  }
  throw connectivity(`http request failed: ${errorText(error)}`);
}

function redirectTarget(res: Response): string {
  const location = res.headers.get('location');
  if (location === null) {
    return 'no Location header';
  }
  try {
    const target = new URL(location, 'http://redirect.invalid');
    return `Location ${target.pathname}${target.search}`;
  } catch {
    return 'unparseable Location header';
  }
}

function statusFailure(res: Response): TaprootError | undefined {
  const { status } = res;
  if (status >= HTTP_REDIRECT_MIN && status < HTTP_CLIENT_ERROR_MIN) {
    return badInput(`http redirect refused (HTTP ${status}, ${redirectTarget(res)}); the plugin does not follow redirects. Request the target path directly.`);
  }
  if (status === HTTP_UNAUTHORIZED) {
    return new TaprootError('AUTH_EXPIRED', 'http 401 unauthorized; check the datasource credentials.');
  }
  if (status === HTTP_FORBIDDEN) {
    return accessDenied('http 403 forbidden.');
  }
  return undefined;
}

async function send(request: HttpRequest): Promise<Response> {
  try {
    return await fetch(request.url, {
      method: 'GET',
      headers: request.headers,
      redirect: 'manual',
      signal: request.signal,
    });
  } catch (error) {
    return rethrowFetchError(request, error);
  }
}

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>, maxBytes: number): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    total += chunk.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => null);
      throw oversized(maxBytes);
    }
    chunks.push(chunk.value);
  }
  return chunks;
}

async function readBounded(request: HttpRequest, res: Response): Promise<string> {
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = res.body?.getReader();
  if (reader === undefined) {
    return '';
  }
  try {
    return Buffer.concat(await drain(reader, request.maxBytes)).toString('utf8');
  } catch (error) {
    if (error instanceof TaprootError) {
      throw error;
    }
    return rethrowFetchError(request, error);
  }
}

export async function fetchBounded(request: HttpRequest): Promise<HttpReply> {
  const res = await send(request);
  const failure = statusFailure(res);
  const declared = Number(res.headers.get('content-length'));
  const isTooLarge = Number.isFinite(declared) && declared > request.maxBytes;
  if (failure !== undefined || isTooLarge) {
    await discardBody(res);
    throw failure ?? oversized(request.maxBytes);
  }
  const body = await readBounded(request, res);
  return { status: res.status, contentType: res.headers.get('content-type') ?? '', body };
}
