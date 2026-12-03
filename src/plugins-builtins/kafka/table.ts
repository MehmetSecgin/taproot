import type { Admin } from '@platformatic/kafka';

export type Table = { columns: string[]; rows: unknown[][] };

export type KafkaVerb = (admin: Admin, tokens: string[]) => Promise<Table>;
