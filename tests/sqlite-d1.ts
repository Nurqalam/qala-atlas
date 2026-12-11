import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SqlDatabase, SqlStatement } from '../lib/membership-store.ts';

/** Execute the production membership SQL against SQLite, with D1's atomic batch semantics. */
class SqliteStatement implements SqlStatement {
  readonly database: DatabaseSync;
  readonly sql: string;
  readonly values: SQLInputValue[];

  constructor(database: DatabaseSync, sql: string, values: SQLInputValue[] = []) {
    this.database = database;
    this.sql = sql;
    this.values = values;
  }

  bind(...values: unknown[]): SqliteStatement {
    return new SqliteStatement(this.database, this.sql, values as SQLInputValue[]);
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.database.prepare(this.sql).get(...this.values) as T | undefined) ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    return { results: this.database.prepare(this.sql).all(...this.values) as T[] };
  }

  execute(): { meta: { changes: number }; results?: unknown[] } {
    const statement = this.database.prepare(this.sql);
    if (statement.columns().length) return { results: statement.all(...this.values), meta: { changes: 0 } };
    return { meta: { changes: Number(statement.run(...this.values).changes) } };
  }

  async run(): Promise<{ meta: { changes: number } }> {
    return this.execute();
  }
}

export class SqliteD1 implements SqlDatabase {
  readonly sqlite = new DatabaseSync(':memory:');

  constructor() {
    this.sqlite.exec('PRAGMA foreign_keys = ON');
    const migrations = new URL('../drizzle/', import.meta.url);
    for (const name of readdirSync(migrations).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
      this.sqlite.exec(readFileSync(new URL(name, migrations), 'utf8'));
    }
  }

  prepare(sql: string): SqlStatement {
    return new SqliteStatement(this.sqlite, sql);
  }

  async batch(statements: SqlStatement[]): Promise<Array<{ meta: { changes: number }; results?: unknown[] }>> {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const results = statements.map(statement => {
        if (!(statement instanceof SqliteStatement) || statement.database !== this.sqlite) throw new Error('Foreign SQLite statement');
        return statement.execute();
      });
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.sqlite.close();
  }
}
