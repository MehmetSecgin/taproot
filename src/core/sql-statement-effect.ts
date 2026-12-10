import { EXPLAIN_KEYWORDS } from './sql-keywords.js';
import { SqlWrites } from '../types/datasource.js';
import type { DatasourceProfile } from '../types/datasource.js';
import { isRecord } from './json-shapes.js';
import { explainAnalyzeTarget, hasExecutableComment, hasSecondStatement, isExplainAnalyze, maskCommentsAndLiterals, parseExecutedStatements } from './sql-parser.js';

type StatementEffect = 'read' | 'mutate';

const COMMAND_MUTATE_RE = /\b(?:insert|update|delete|alter|drop|truncate|create|replace|grant|revoke|rename)\b/iu;
const COMMAND_VERB_RE = /^\s*(?<verb>\S*)/u;
const LEADING_KEYWORD_RE = /^[\s(]*(?<keyword>[a-z]+)/iu;
const READ_KEYWORDS = new Set(['select', 'with', 'show', ...EXPLAIN_KEYWORDS]);
const SIDE_EFFECT_RE = /\binto\b|:=|\b(?:get_lock|release_lock|release_all_locks|nextval|setval)\b|\bnext\s+value\s+for\b/iu;
const DATA_CHANGE_RE = /\b(?:insert|update|delete|replace)\b/iu;
const DATA_WRITE_TYPES = new Set(['insert', 'replace', 'update', 'delete']);
const ROW_SCOPED_WRITE_TYPES = new Set(['update', 'delete']);

function leadingKeyword(maskedSql: string): string {
  return LEADING_KEYWORD_RE.exec(maskedSql)?.groups?.keyword?.toLowerCase() ?? '';
}

function isSelectStatement(statement: unknown): boolean {
  return typeof statement === 'object' && statement !== null && 'type' in statement && statement.type === 'select';
}

function classifySelect(sql: string, maskedSql: string, keyword: 'select' | 'with'): StatementEffect {
  const statements = parseExecutedStatements(sql);
  if (statements !== undefined) {
    return statements.every((statement) => isSelectStatement(statement)) ? 'read' : 'mutate';
  }
  return keyword === 'with' && DATA_CHANGE_RE.test(maskedSql) ? 'mutate' : 'read';
}

function classifyNonExplain(sql: string, maskedSql: string, keyword: string): StatementEffect {
  if (keyword === 'select' || keyword === 'with') {
    return classifySelect(sql, maskedSql, keyword);
  }
  return keyword === 'show' ? 'read' : 'mutate';
}

export function classifySql(sql: string): StatementEffect {
  const maskedSql = maskCommentsAndLiterals(sql);
  if (SIDE_EFFECT_RE.test(maskedSql) || hasSecondStatement(sql)) {
    return 'mutate';
  }
  const keyword = leadingKeyword(maskedSql);
  if (!EXPLAIN_KEYWORDS.has(keyword)) {
    return classifyNonExplain(sql, maskedSql, keyword);
  }
  if (!isExplainAnalyze(sql)) {
    return 'read';
  }
  const target = explainAnalyzeTarget(sql);
  return target === undefined ? 'mutate' : classifySql(target);
}

export function classifyCommand(command: string): StatementEffect {
  const verb = COMMAND_VERB_RE.exec(command)?.groups?.verb ?? '';
  return COMMAND_MUTATE_RE.test(verb) ? 'mutate' : 'read';
}

export function isMultiStatementRead(sql: string): boolean {
  return READ_KEYWORDS.has(leadingKeyword(maskCommentsAndLiterals(sql))) && hasSecondStatement(sql);
}

function statementType(statement: unknown): string {
  return isRecord(statement) && typeof statement.type === 'string' ? statement.type : '';
}

function hasWhereClause(statement: unknown): boolean {
  return isRecord(statement) && statement.where !== null && statement.where !== undefined;
}

function onlyStatement(sql: string): unknown {
  const statements = parseExecutedStatements(sql);
  return statements?.length === 1 ? statements[0] : undefined;
}

function dataWriteRefusal(statement: unknown, datasourceName: string): string | undefined {
  const type = statementType(statement);
  if (!DATA_WRITE_TYPES.has(type)) {
    return `datasource '${datasourceName}' takes INSERT, UPDATE, DELETE and REPLACE writes. Re-add it with --sql-writes any to run other statements.`;
  }
  if (ROW_SCOPED_WRITE_TYPES.has(type) && !hasWhereClause(statement)) {
    return `add a WHERE clause: datasource '${datasourceName}' refuses ${type.toUpperCase()} without one. Re-add it with --sql-writes any to allow it.`;
  }
  return undefined;
}

export function writeRefusal(sql: string, datasource: DatasourceProfile): string | undefined {
  if (hasExecutableComment(sql)) {
    return 'drop the executable comment (/*! */) from the write: the server runs it and TapRoot cannot check it.';
  }
  const statement = onlyStatement(sql);
  if (statementType(statement) === '') {
    return 'TapRoot runs a write only as one statement it can parse.';
  }
  return datasource.policy.sqlWrites === SqlWrites.Any ? undefined : dataWriteRefusal(statement, datasource.name);
}
