import { propertyOf } from '../../core/object-property.js';
import { isList, isRecord } from '../../core/json-shapes.js';
import { badInput } from '../../core/taproot-error.js';
import { nonEmptyOr, textUnlessFalsy } from '../../core/text-presence.js';
import { HTTP_NOT_FOUND, RABBITMQ_MAX_ROWS } from './constants.js';
import { getJson } from './http.js';
import type { RequestContext } from './http.js';
import { globToRegExp } from './verb.js';
import type { Verb } from './verb.js';

const QUEUE_COLUMNS = ['name', 'messages', 'messages_ready', 'messages_unacknowledged', 'consumers', 'state'];
const BINDING_COLUMNS = ['exchange', 'routing_key', 'arguments_present'];

export type Listing = { columns: string[]; rows: unknown[][]; truncated: boolean };

function queueRow(queue: unknown): unknown[] {
  return QUEUE_COLUMNS.map((column) => propertyOf(queue, column) ?? null);
}

function bindingRow(binding: unknown): unknown[] {
  const args = propertyOf(binding, 'arguments');
  return [
    nonEmptyOr(textUnlessFalsy(propertyOf(binding, 'source')), '(default)'),
    textUnlessFalsy(propertyOf(binding, 'routing_key')),
    isRecord(args) && Object.keys(args).length > 0,
  ];
}

function cap(columns: string[], rows: unknown[][]): Listing {
  return { columns, rows: rows.slice(0, RABBITMQ_MAX_ROWS), truncated: rows.length > RABBITMQ_MAX_ROWS };
}

function queuePath(vhost: string, name: string): string {
  return `/api/queues/${vhost}/${encodeURIComponent(name)}`;
}

function asList(json: unknown): unknown[] {
  return isList(json) ? json : [];
}

async function listQueues(context: RequestContext, vhost: string, glob: string | undefined): Promise<Listing> {
  const { status, json } = await getJson(context, `/api/queues/${vhost}?columns=${QUEUE_COLUMNS.join(',')}`);
  if (status === HTTP_NOT_FOUND) {
    throw badInput('vhost not found.');
  }
  const pattern = glob === undefined ? undefined : globToRegExp(glob);
  const matched = asList(json).filter(
    (queue) => pattern === undefined || pattern.test(textUnlessFalsy(propertyOf(queue, 'name'))),
  );
  return cap(QUEUE_COLUMNS, matched.map((queue) => queueRow(queue)));
}

async function getQueueReply(context: RequestContext, path: string, name: string): Promise<unknown> {
  const { status, json } = await getJson(context, path);
  if (status === HTTP_NOT_FOUND) {
    throw badInput(`queue '${name}' not found in vhost.`);
  }
  return json;
}

export async function runVerb(context: RequestContext, vhost: string, parsed: Verb): Promise<Listing> {
  if (parsed.verb === 'queues') {
    return listQueues(context, vhost, parsed.glob);
  }
  if (parsed.verb === 'queue') {
    const queue = await getQueueReply(context, queuePath(vhost, parsed.name), parsed.name);
    return cap(QUEUE_COLUMNS, [queueRow(queue)]);
  }
  const bindings = asList(await getQueueReply(context, `${queuePath(vhost, parsed.name)}/bindings`, parsed.name));
  return cap(BINDING_COLUMNS, bindings.map((binding) => bindingRow(binding)));
}
