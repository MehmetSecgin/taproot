import type { Connection } from 'mysql2/promise';
import type { QueryResult } from '../../types/plugin.js';
import { isRecord } from '../../core/json-shapes.js';
import { rawConnectionOf } from './raw-connection.js';

type RowStreamOptions = {
  timeoutMs: number | undefined;
  maxRows: number | undefined;
  signal: AbortSignal | undefined;
};

type WriteOutcome = { affectedRows: unknown; insertId: unknown };

function isWriteOutcome(value: unknown): value is WriteOutcome {
  return isRecord(value) && 'affectedRows' in value && 'insertId' in value;
}

function writeResult({ affectedRows, insertId }: WriteOutcome): QueryResult['result'] {
  if (insertId === 0) {
    return { columns: ['affectedRows'], rows: [[affectedRows]] };
  }
  return { columns: ['affectedRows', 'insertId'], rows: [[affectedRows, insertId]] };
}

export function destroyConnectionAndSocket(conn: Connection): void {
  conn.destroy();
  rawConnectionOf(conn).stream.destroy();
}

async function streamRows(conn: Connection, sql: string, { timeoutMs, maxRows }: RowStreamOptions): Promise<QueryResult['result']> {
  const raw = rawConnectionOf(conn);
  return new Promise((resolve, reject) => {
    let columns: string[] = [];
    const rows: unknown[][] = [];
    const writeOutcomes: WriteOutcome[] = [];
    let settled = false;
    const settle = (result: QueryResult['result']): void => {
      settled = true;
      resolve(result);
    };
    raw.query({ sql, rowsAsArray: true, timeout: timeoutMs })
      .on('fields', (fields) => {
        if (Array.isArray(fields)) {
          columns = fields.map((field) => field.name);
        }
      })
      .on('result', (row) => {
        if (isWriteOutcome(row)) {
          writeOutcomes.push(row);
          return;
        }
        if (settled || !Array.isArray(row)) {
          return;
        }
        if (rows.length === maxRows) {
          destroyConnectionAndSocket(conn);
          settle({ columns, rows, truncated: true });
          return;
        }
        rows.push(row);
      })
      .on('error', (error) => {
        if (!settled) {
          reject(error);
        }
      })
      .on('end', () => {
        if (settled) {
          return;
        }
        const writeOutcome = writeOutcomes.at(-1);
        if (writeOutcome === undefined) {
          settle({ columns, rows });
        } else {
          settle(writeResult(writeOutcome));
        }
      });
  });
}

export async function streamRowsUntilAborted(conn: Connection, sql: string, options: RowStreamOptions): Promise<QueryResult['result']> {
  const abort = (): void => {
    destroyConnectionAndSocket(conn);
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    return await streamRows(conn, sql, options);
  } finally {
    options.signal?.removeEventListener('abort', abort);
  }
}
