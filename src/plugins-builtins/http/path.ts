import { badInput } from '../../core/taproot-error.js';

const FORBIDDEN_CHARS = /[#\\\s\p{Cc}]/u;

export type RequestPath = { path: string; search: string };

function splitQuery(text: string): RequestPath {
  const queryStart = text.indexOf('?');
  if (queryStart === -1) {
    return { path: text, search: '' };
  }
  return { path: text.slice(0, queryStart), search: text.slice(queryStart) };
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    throw badInput('http path has malformed percent-encoding.');
  }
}

function assertSafeShape(text: string): void {
  if (!text.startsWith('/') || text.startsWith('//')) {
    throw badInput('http path must start with a single "/" and must not name a host.');
  }
  if (FORBIDDEN_CHARS.test(text)) {
    throw badInput('http path has a fragment, backslash, whitespace or control character.');
  }
}

function assertNoTraversal(path: string): void {
  const decoded = decodePath(path);
  if (decoded.includes('%')) {
    throw badInput('http path is double-encoded; refused.');
  }
  if (decoded.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw badInput('http path contains a dot segment; refused.');
  }
}

export function checkRequestPath(input: string, prefixes: string[]): RequestPath {
  const text = input.trim();
  assertSafeShape(text);
  const parts = splitQuery(text);
  assertNoTraversal(parts.path);
  if (!prefixes.some((prefix) => parts.path === prefix || parts.path.startsWith(`${prefix}/`))) {
    throw badInput(
      `http path '${parts.path}' is outside the allowed prefixes (${prefixes.join(', ')}). Widen them with --hint allowPathPrefixes=<prefix>[,<prefix>].`,
    );
  }
  return parts;
}
