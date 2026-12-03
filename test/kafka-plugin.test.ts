import { beforeEach, describe, expect, it, vi } from 'vitest';
import { kafkaClients, resetKafkaClients } from './helpers/kafka-fake-admin.js';
import { createNoop } from './helpers/noop.js';
import { kafkaPlugin } from '../src/plugins-builtins/kafka/index.js';
import type { DatasourceProfile } from '../src/types/datasource.js';
import type { DoctorCheck, QueryRequest, QueryResult } from '../src/types/plugin.js';

vi.mock('@platformatic/kafka', async () => {
  const fake = await import('./helpers/kafka-fake-admin.js');
  return { Admin: fake.FakeAdminClient, Consumer: fake.kafkaClients.consumerConstructed, Producer: fake.kafkaClients.producerConstructed };
});

function datasource(): DatasourceProfile {
  return {
    name: 'qa-events',
    kind: 'kafka',
    env: 'qa',
    tags: [],
    connection: { host: '127.0.0.1', port: 9092 },
    credentialRef: 'qa-events',
    policy: { allowRead: true, allowMutate: false, allowedCapabilities: ['executeRead'] },
    updatedAt: new Date().toISOString(),
  };
}

function read(query: string, overrides: Partial<QueryRequest> = {}): QueryRequest {
  return { datasource: datasource(), query, capability: 'executeRead', timeoutMs: 5000, sessionTimeZone: '+00:00', signal: undefined, ...overrides };
}

let { admin } = kafkaClients;

async function exec(request: QueryRequest, creds: Record<string, string> = {}): Promise<QueryResult> {
  if (kafkaPlugin.execute === undefined) {
    throw new Error('kafka plugin has no execute');
  }
  return kafkaPlugin.execute(request, creds);
}

async function doctor(): Promise<DoctorCheck[]> {
  if (kafkaPlugin.doctor === undefined) {
    throw new Error('kafka plugin has no doctor');
  }
  return kafkaPlugin.doctor({ datasource: datasource(), credentials: {} });
}

describe('kafka plugin', () => {
  beforeEach(() => {
    admin = resetKafkaClients();
  });

  it('declares no mutate capability', () => {
    expect(kafkaPlugin.manifest.capabilities).toStrictEqual(['doctor', 'executeRead']);
  });

  it('constructs only an admin client, never a consumer or producer', async () => {
    await exec(read('topics'), {});
    await exec(read('lag GROUP orders-reader'), {});

    expect(kafkaClients.adminConstructed).toHaveBeenCalledTimes(2);
    expect(kafkaClients.consumerConstructed).not.toHaveBeenCalled();
    expect(kafkaClients.producerConstructed).not.toHaveBeenCalled();
  });

  it('connects to the datasource broker with plain credentials as SASL and ssl as tls', async () => {
    const request = read('topics');
    request.datasource.connection = { host: 'broker.example', port: 9093, ssl: true };

    await exec(request, { user: 'reader', password: 'secret' });

    expect(kafkaClients.adminConstructed).toHaveBeenCalledWith(expect.objectContaining({
      bootstrapBrokers: ['broker.example:9093'],
      tls: {},
      sasl: { mechanism: 'PLAIN', username: 'reader', password: 'secret' },
    }));
  });

  it('passes the query timeout to the broker client', async () => {
    await exec(read('topics', { timeoutMs: 1234 }), {});

    expect(kafkaClients.adminConstructed).toHaveBeenCalledWith(expect.objectContaining({ timeout: 1234, requestTimeout: 1234 }));
  });

  it('reports a broker timeout as QUERY_TIMEOUT', async () => {
    admin.listTopics.mockRejectedValue(Object.assign(new Error('Request timed out'), { code: 'PLT_KFK_TIMEOUT' }));

    const run = exec(read('topics', { timeoutMs: 1234 }), {});

    await expect(run).rejects.toMatchObject({ code: 'QUERY_TIMEOUT' });
  });

  it('rejects with the abort reason and closes the client when the signal aborts mid-call', async () => {
    const controller = new AbortController();
    admin.listTopics.mockReturnValue(new Promise<string[]>(createNoop()));

    const run = exec(read('topics', { signal: controller.signal }), {});
    await vi.waitFor(() => {
      expect(admin.listTopics).toHaveBeenCalledWith();
    });
    controller.abort(new Error('cancelled by caller'));

    await expect(run).rejects.toThrow('cancelled by caller');
    expect(admin.close).toHaveBeenCalledOnce();
  });

  it('does not open a client when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled by caller'));

    const run = exec(read('topics', { signal: controller.signal }), {});

    await expect(run).rejects.toThrow('cancelled by caller');
    expect(kafkaClients.adminConstructed).not.toHaveBeenCalled();
  });

  it('lists topics filtered by MATCH with partition counts', async () => {
    const result = await exec(read('topics MATCH orders.*'), {});

    expect(result.result.columns).toStrictEqual(['topic', 'partitions', 'replicationFactor']);
    expect(result.result.rows).toStrictEqual([['orders.created', 2, 2]]);
  });

  it('describes a topic per partition with log start and end', async () => {
    const result = await exec(read('describe orders.created'), {});

    expect(result.result.rows).toStrictEqual([[0, 1, '1,2', '1,2', '0', '10'], [1, 1, '1,2', '1,2', '2', '7']]);
  });

  it('lists groups with state', async () => {
    const result = await exec(read('groups'), {});

    expect(result.result.rows).toStrictEqual([['billing-reader', 'Stable', 'range'], ['orders-reader', 'Stable', 'range']]);
  });

  it('reports lag per partition for a group and never counts a missing commit as zero', async () => {
    const result = await exec(read('lag GROUP orders-reader'), {});

    expect(result.result.columns).toStrictEqual(['topic', 'partition', 'committed', 'logEnd', 'lag']);
    expect(result.result.rows).toStrictEqual([
      ['orders.created', 0, '8', '10', 2],
      ['orders.created', 1, null, '7', null],
    ]);
  });

  it('fails with BAD_INPUT for a group the broker reports as Dead', async () => {
    const run = exec(read('lag GROUP nobody'), {});

    await expect(run).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(run).rejects.toThrow(/nobody/u);
  });

  it('lists only groups that committed on a topic for lag TOPIC with one offsets call', async () => {
    const result = await exec(read('lag TOPIC billing.paid'), {});

    expect(result.result.columns).toStrictEqual(['group', 'partition', 'committed', 'logEnd', 'lag']);
    expect(result.result.rows).toStrictEqual([['billing-reader', 0, '3', '3', 0]]);
    expect(admin.listConsumerGroupOffsets).toHaveBeenCalledOnce();
  });

  it('refuses lag without exactly one selector', async () => {
    const run = exec(read('lag'), {});

    await expect(run).rejects.toThrow(/exactly one selector/u);
  });

  it('refuses unknown verbs and still closes the client after a failure', async () => {
    const unknown = exec(read('produce orders.created hi'), {});
    const bad = exec(read('describe'), {});

    await expect(unknown).rejects.toThrow(/not supported/u);
    await expect(bad).rejects.toThrow(/exactly one topic/u);
    expect(admin.close).toHaveBeenCalledTimes(kafkaClients.adminConstructed.mock.calls.length);
  });

  it('doctor reports the broker answer', async () => {
    const checks = await doctor();

    expect(checks[0]).toStrictEqual(expect.objectContaining({ status: 'ok', detail: 'broker answered; 2 topic(s)' }));
  });
});
