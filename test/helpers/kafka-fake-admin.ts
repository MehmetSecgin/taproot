import { vi } from 'vitest';
import type { Mock } from 'vitest';

const LATEST = -1n;

type Range = { low: bigint; high: bigint };
type OffsetTopic = { name: string; partitions: { partitionIndex: number; timestamp: bigint }[] };
type GroupSelector = string | { groupId: string; topics?: { name: string }[] };

type ListTopics = () => Promise<string[]>;
type Metadata = (request: { topics: string[] }) => Promise<unknown>;
type ListOffsets = (request: { topics: OffsetTopic[] }) => Promise<unknown>;
type ListGroups = () => Promise<Map<string, unknown>>;
type DescribeGroups = (request: { groups: string[] }) => Promise<Map<string, unknown>>;
type ListConsumerGroupOffsets = (request: { groups: GroupSelector[] }) => Promise<unknown[]>;
type Close = () => Promise<void>;

export type FakeAdmin = {
  listTopics: Mock<ListTopics>;
  metadata: Mock<Metadata>;
  listOffsets: Mock<ListOffsets>;
  listGroups: Mock<ListGroups>;
  describeGroups: Mock<DescribeGroups>;
  listConsumerGroupOffsets: Mock<ListConsumerGroupOffsets>;
  close: Mock<Close>;
};

const ENDS: Record<string, Range[]> = {
  'orders.created': [{ low: 0n, high: 10n }, { low: 2n, high: 7n }],
  'billing.paid': [{ low: 0n, high: 3n }],
};

const COMMITS: Record<string, Record<string, bigint[]>> = {
  'orders-reader': { 'orders.created': [8n, -1n] },
  'billing-reader': { 'billing.paid': [3n] },
};

function rangesOf(name: string): Range[] {
  return ENDS[name] ?? [{ low: 0n, high: 0n }];
}

function topicMetadata(name: string): [string, unknown] {
  const partitions = rangesOf(name).map(() => ({ leader: 1, replicas: [1, 2], isr: [1, 2] }));
  return [name, { partitionsCount: partitions.length, partitions }];
}

function offsetsOfTopic(topic: OffsetTopic): unknown {
  const ranges = ENDS[topic.name];
  return {
    name: topic.name,
    partitions: topic.partitions.map((partition) => {
      const range = ranges?.[partition.partitionIndex];
      return { partitionIndex: partition.partitionIndex, offset: partition.timestamp === LATEST ? range?.high : range?.low };
    }),
  };
}

function committedOffsets(selector: GroupSelector): unknown {
  const groupId = typeof selector === 'string' ? selector : selector.groupId;
  const wanted = typeof selector === 'string' ? undefined : selector.topics?.map((topic) => topic.name);
  const committed = Object.entries(COMMITS[groupId] ?? {})
    .filter(([name]) => wanted?.includes(name) ?? true)
    .map(([name, offsets]) => ({ name, partitions: offsets.map((committedOffset, partitionIndex) => ({ partitionIndex, committedOffset })) }));
  const missing = (wanted ?? [])
    .filter((name) => !committed.some((topic) => topic.name === name))
    .map((name) => ({ name, partitions: (ENDS[name] ?? []).map((_range, partitionIndex) => ({ partitionIndex, committedOffset: -1n })) }));
  return { groupId, topics: [...committed, ...missing] };
}

function describedGroup(id: string): [string, unknown] {
  const exists = id in COMMITS;
  return [id, { id, state: exists ? 'Stable' : 'Dead', protocol: exists ? 'range' : '' }];
}

export function createFakeAdmin(): FakeAdmin {
  return {
    listTopics: vi.fn<ListTopics>(async () => Object.keys(ENDS)),
    metadata: vi.fn<Metadata>(async ({ topics }) => ({ topics: new Map(topics.map((name) => topicMetadata(name))) })),
    listOffsets: vi.fn<ListOffsets>(async ({ topics }) => topics.map((topic) => offsetsOfTopic(topic))),
    listGroups: vi.fn<ListGroups>(async () => new Map(Object.keys(COMMITS).map((id) => [id, { id }]))),
    describeGroups: vi.fn<DescribeGroups>(async ({ groups }) => new Map(groups.map((id) => describedGroup(id)))),
    listConsumerGroupOffsets: vi.fn<ListConsumerGroupOffsets>(async ({ groups }) => groups.map((selector) => committedOffsets(selector))),
    close: vi.fn<Close>(async () => {
      await Promise.resolve();
    }),
  };
}

export const kafkaClients = {
  admin: createFakeAdmin(),
  adminConstructed: vi.fn<(options: unknown) => void>(),
  consumerConstructed: vi.fn<() => void>(),
  producerConstructed: vi.fn<() => void>(),
};

export function resetKafkaClients(): FakeAdmin {
  kafkaClients.admin = createFakeAdmin();
  kafkaClients.adminConstructed.mockReset();
  kafkaClients.consumerConstructed.mockReset();
  kafkaClients.producerConstructed.mockReset();
  return kafkaClients.admin;
}

export class FakeAdminClient {
  private readonly backend = kafkaClients.admin;

  public constructor(options: unknown) {
    kafkaClients.adminConstructed(options);
  }

  public async listTopics(): Promise<string[]> {
    return this.backend.listTopics();
  }

  public async metadata(request: { topics: string[] }): Promise<unknown> {
    return this.backend.metadata(request);
  }

  public async listOffsets(request: { topics: OffsetTopic[] }): Promise<unknown> {
    return this.backend.listOffsets(request);
  }

  public async listGroups(): Promise<Map<string, unknown>> {
    return this.backend.listGroups();
  }

  public async describeGroups(request: { groups: string[] }): Promise<Map<string, unknown>> {
    return this.backend.describeGroups(request);
  }

  public async listConsumerGroupOffsets(request: { groups: GroupSelector[] }): Promise<unknown[]> {
    return this.backend.listConsumerGroupOffsets(request);
  }

  public async close(): Promise<void> {
    return this.backend.close();
  }
}
