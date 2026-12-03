import type { Admin } from '@platformatic/kafka';
import { badInput } from '../../core/taproot-error.js';
import { KAFKA_EARLIEST_OFFSET, KAFKA_LATEST_OFFSET } from './constants.js';
import { matchFilter } from './glob.js';
import { offsetText, offsetsAt } from './offsets.js';
import type { KafkaVerb } from './table.js';

type TopicMeta = { partitionsCount: number; partitions: { replicas: number[] }[] };

async function topicMeta(admin: Admin, names: string[]): Promise<Map<string, TopicMeta>> {
  const { topics: meta } = await admin.metadata({ topics: names });
  return meta;
}

async function describeGroups(admin: Admin, ids: string[]): Promise<{ id: string; state: string; protocol: string }[]> {
  const described = await admin.describeGroups({ groups: ids });
  return [...described.values()];
}

function byFirstColumn(left: unknown[], right: unknown[]): number {
  return String(left[0]).localeCompare(String(right[0]));
}

export const topics: KafkaVerb = async (admin, tokens) => {
  const match = matchFilter(tokens, 'topics');
  const listed = await admin.listTopics();
  const names = listed.filter((name) => match?.test(name) ?? true);
  const meta = names.length > 0 ? await topicMeta(admin, names) : new Map<string, TopicMeta>();
  const rows = [...meta].map(([name, topic]) => [name, topic.partitionsCount, topic.partitions[0]?.replicas.length ?? 0]);
  return { columns: ['topic', 'partitions', 'replicationFactor'], rows: rows.toSorted(byFirstColumn) };
};

export const describe: KafkaVerb = async (admin, tokens) => {
  const [, topic, ...extra] = tokens;
  if (topic === undefined || extra.length > 0) {
    throw badInput('kafka describe takes exactly one topic: describe <topic>.');
  }
  const { topics: described } = await admin.metadata({ topics: [topic] });
  const partitions = described.get(topic)?.partitions ?? [];
  const requested = new Map([[topic, partitions.map((_partition, index) => index)]]);
  const [low, high] = await Promise.all([offsetsAt(admin, requested, KAFKA_EARLIEST_OFFSET), offsetsAt(admin, requested, KAFKA_LATEST_OFFSET)]);
  const rows = partitions.map((partition, index) => [
    index,
    partition.leader,
    partition.replicas.join(','),
    partition.isr.join(','),
    offsetText(low.get(topic)?.get(index)),
    offsetText(high.get(topic)?.get(index)),
  ]);
  return { columns: ['partition', 'leader', 'replicas', 'isr', 'logStart', 'logEnd'], rows };
};

export const groups: KafkaVerb = async (admin, tokens) => {
  const match = matchFilter(tokens, 'groups');
  const listed = await admin.listGroups();
  const ids = [...listed.keys()].filter((id) => match?.test(id) ?? true);
  const described = ids.length > 0 ? await describeGroups(admin, ids) : [];
  const rows = described.map((group) => [group.id, group.state, group.protocol]);
  return { columns: ['group', 'state', 'protocol'], rows: rows.toSorted(byFirstColumn) };
};
