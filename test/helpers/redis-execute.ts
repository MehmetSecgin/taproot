import { redisPlugin } from '../../src/plugins-builtins/redis/index.js';
import type { QueryRequest } from '../../src/types/plugin.js';

export async function executeRedis(request: QueryRequest, credentials: Record<string, string>): ReturnType<NonNullable<typeof redisPlugin.execute>> {
  const { execute } = redisPlugin;
  if (execute === undefined) {
    throw new Error('redis plugin has no execute');
  }
  return execute.call(redisPlugin, request, credentials);
}
