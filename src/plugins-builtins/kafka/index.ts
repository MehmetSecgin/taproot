import { badInput } from '../../core/taproot-error.js';
import { nowIso } from '../../core/time.js';
import type { QueryResult, TapRootPlugin } from '../../types/plugin.js';
import { withAdmin } from './admin.js';
import { pingKafka } from './doctor.js';
import { lag } from './lag.js';
import { describe, groups, topics } from './listing.js';
import type { KafkaVerb } from './table.js';

const VERBS: Record<string, KafkaVerb> = {
  TOPICS: topics,
  DESCRIBE: describe,
  GROUPS: groups,
  LAG: lag,
};

function verbFor(verb: string): KafkaVerb {
  const run = Object.hasOwn(VERBS, verb) ? VERBS[verb] : undefined;
  if (run === undefined) {
    throw badInput(`kafka verb '${verb === '' ? '(none)' : verb}' not supported; use topics, describe, groups or lag.`);
  }
  return run;
}

export const kafkaPlugin: TapRootPlugin = {
  manifest: {
    name: 'kafka',
    capabilities: ['doctor', 'executeRead'],
  },

  doctor: pingKafka,

  async execute(request, creds): Promise<QueryResult> {
    const startedAt = nowIso();
    const start = Date.now();
    const tokens = request.query.trim().split(/\s+/u).filter(Boolean);
    const run = verbFor((tokens[0] ?? '').toUpperCase());
    const table = await withAdmin({
      datasource: request.datasource,
      creds,
      options: request,
      run: async (admin) => run(admin, tokens),
    });
    return {
      datasource: request.datasource.name,
      plugin: 'kafka',
      capability: request.capability,
      query: { native: request.query },
      result: { columns: table.columns, rows: table.rows },
      timings: { startedAt, endedAt: nowIso(), durationMs: Date.now() - start },
      warnings: [],
      classification: 'success',
    };
  },
};
