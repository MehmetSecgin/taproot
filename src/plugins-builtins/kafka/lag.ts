import type { Admin } from '@platformatic/kafka';
import { badInput } from '../../core/taproot-error.js';
import { KAFKA_LATEST_OFFSET, SELECTOR_TOKEN_COUNT } from './constants.js';
import { offsetText, offsetsAt } from './offsets.js';
import type { KafkaVerb, Table } from './table.js';

type CommittedPartition = { partitionIndex: number; committedOffset: bigint };

type LagRow = { cells: unknown[]; hasCommit: boolean };

function lagRows(label: string, partitions: CommittedPartition[], ends: Map<number, bigint> | undefined): LagRow[] {
  return partitions
    .toSorted((left, right) => left.partitionIndex - right.partitionIndex)
    .map((partition) => {
      const hasCommit = partition.committedOffset >= 0n;
      const logEnd = ends?.get(partition.partitionIndex);
      const lag = hasCommit && logEnd !== undefined ? Number(logEnd - partition.committedOffset) : null;
      const committed = hasCommit ? String(partition.committedOffset) : null;
      return { cells: [label, partition.partitionIndex, committed, offsetText(logEnd), lag], hasCommit };
    });
}

async function lagForGroup(admin: Admin, groupId: string): Promise<Table> {
  const described = await admin.describeGroups({ groups: [groupId] });
  if (described.get(groupId)?.state === 'Dead') {
    throw badInput(`kafka consumer group '${groupId}' does not exist; list groups with: groups.`);
  }
  const [group] = await admin.listConsumerGroupOffsets({ groups: [groupId] });
  const committed = (group?.topics ?? []).toSorted((left, right) => left.name.localeCompare(right.name));
  const requested = new Map(committed.map((topic) => [topic.name, topic.partitions.map((partition) => partition.partitionIndex)]));
  const ends = await offsetsAt(admin, requested, KAFKA_LATEST_OFFSET);
  const rows = committed.flatMap((topic) => lagRows(topic.name, topic.partitions, ends.get(topic.name)).map((row) => row.cells));
  return { columns: ['topic', 'partition', 'committed', 'logEnd', 'lag'], rows };
}

async function partitionCount(admin: Admin, topic: string): Promise<number> {
  const { topics: described } = await admin.metadata({ topics: [topic] });
  return described.get(topic)?.partitionsCount ?? 0;
}

async function lagForTopic(admin: Admin, topic: string): Promise<Table> {
  const columns = ['group', 'partition', 'committed', 'logEnd', 'lag'];
  const count = await partitionCount(admin, topic);
  const partitionIndexes = Array.from({ length: count }, (_value, index) => index);
  const listed = await admin.listGroups();
  const ids = [...listed.keys()].toSorted();
  if (ids.length === 0 || count === 0) {
    return { columns, rows: [] };
  }
  const [ends, offsets] = await Promise.all([
    offsetsAt(admin, new Map([[topic, partitionIndexes]]), KAFKA_LATEST_OFFSET),
    admin.listConsumerGroupOffsets({ groups: ids.map((groupId) => ({ groupId, topics: [{ name: topic, partitionIndexes }] })) }),
  ]);
  const rows = offsets
    .toSorted((left, right) => left.groupId.localeCompare(right.groupId))
    .flatMap((group) => {
      const entries = group.topics.filter((entry) => entry.name === topic);
      const groupRows = entries.flatMap((entry) => lagRows(group.groupId, entry.partitions, ends.get(entry.name)));
      return groupRows.some((row) => row.hasCommit) ? groupRows.map((row) => row.cells) : [];
    });
  return { columns, rows };
}

export const lag: KafkaVerb = async (admin, tokens) => {
  const [, rawSelector, value] = tokens;
  const selector = rawSelector?.toUpperCase();
  if (tokens.length !== SELECTOR_TOKEN_COUNT || value === undefined || (selector !== 'GROUP' && selector !== 'TOPIC')) {
    throw badInput('kafka lag needs exactly one selector: lag GROUP <id> or lag TOPIC <name>.');
  }
  return selector === 'GROUP' ? lagForGroup(admin, value) : lagForTopic(admin, value);
};
