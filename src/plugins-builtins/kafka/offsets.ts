import type { Admin } from '@platformatic/kafka';

export function offsetText(offset: bigint | undefined): string | null {
  return offset === undefined ? null : String(offset);
}

export async function offsetsAt(admin: Admin, partitionsByTopic: Map<string, number[]>, timestamp: bigint): Promise<Map<string, Map<number, bigint>>> {
  const topics = [...partitionsByTopic]
    .filter(([, partitions]) => partitions.length > 0)
    .map(([name, partitions]) => ({ name, partitions: partitions.map((partitionIndex) => ({ partitionIndex, timestamp })) }));
  const listed = topics.length > 0 ? await admin.listOffsets({ topics }) : [];
  return new Map(listed.map((topic) => [topic.name, new Map(topic.partitions.map((partition) => [partition.partitionIndex, partition.offset]))]));
}
