import { badInput } from '../../core/taproot-error.js';

const MATCH_QUERY_PARTS = 3;
const NAMED_QUERY_PARTS = 2;
const GLOB_SPECIALS = /[.+^${}()|[\]\\]/gu;

export type Verb = { verb: 'queues'; glob?: string } | { verb: 'queue' | 'bindings'; name: string };

function splitWords(query: string): string[] {
  return query
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== '');
}

function parseQueues(parts: string[]): Verb {
  if (parts.length === 1) {
    return { verb: 'queues' };
  }
  const [, keyword, glob] = parts;
  if (parts.length === MATCH_QUERY_PARTS && keyword?.toUpperCase() === 'MATCH') {
    return { verb: 'queues', glob };
  }
  throw badInput('usage: queues [MATCH <glob>]');
}

function parseNamed(verb: 'queue' | 'bindings', parts: string[]): Verb {
  const [, name] = parts;
  if (parts.length !== NAMED_QUERY_PARTS || name === undefined) {
    throw badInput(`usage: ${verb} <queue-name>`);
  }
  return { verb, name };
}

export function parseVerb(query: string): Verb {
  const parts = splitWords(query);
  const first = parts[0] ?? '';
  const verb = first.toLowerCase();
  if (verb === 'queues') {
    return parseQueues(parts);
  }
  if (verb === 'queue' || verb === 'bindings') {
    return parseNamed(verb, parts);
  }
  throw badInput(`rabbitmq verb '${first}' not in allow-list (queues, queue, bindings).`);
}

export function globToRegExp(glob: string): RegExp {
  const escaped = glob.replaceAll(GLOB_SPECIALS, String.raw`\$&`).replaceAll('*', '.*').replaceAll('?', '.');
  return new RegExp(`^${escaped}$`, 'u');
}
