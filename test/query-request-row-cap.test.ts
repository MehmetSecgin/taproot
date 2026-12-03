import { describe, expect, it } from 'vitest';
import { queryExecutionRequest } from '../src/cli/query-request.js';

describe('cli query request', () => {
  it('caps the rows of a query at 1000 by default', () => {
    // act
    const request = queryExecutionRequest(
      { datasource: 'qa-profiles', sql: 'SELECT id FROM profiles' },
      { target: { env: 'qa', namespace: '', service: '' }, allowDiscovery: false, timeoutMs: 15_000 },
    );

    // assert
    expect(request.maxRows).toBe(1000);
  });
});
