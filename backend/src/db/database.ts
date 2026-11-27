import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Ensure PostgreSQL COUNT(*) / SUM(...) int8 values return JavaScript numbers matching SQLite
pg.types.setTypeParser(20, (val: string) => Number(val));

export type SqlParam = string | number | boolean | null | undefined;

export interface DbQueryExecutor {
  queryOne<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | undefined>;
  queryAll<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  execute(sql: string, params?: SqlParam[]): Promise<{ changes: number }>;
  insert(sql: string, params?: SqlParam[]): Promise<number>;
}

export interface DbClient extends DbQueryExecutor {
  readonly dialect: 'sqlite' | 'postgres';
  transaction<T>(fn: (tx: DbQueryExecutor) => Promise<T>): Promise<T>;
  runMigrations(): Promise<void>;
  close(): Promise<void>;
}

function normalizeSqlForPg(rawSql: string, appendReturningId = false): string {
  let sql = rawSql;

  // Translate SQLite INSERT OR IGNORE -> Postgres INSERT ... ON CONFLICT DO NOTHING
  const isInsertOrIgnore = /^\s*INSERT\s+OR\s+IGNORE\s+INTO\s+/i.test(sql);
  if (isInsertOrIgnore) {
    sql = sql.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\s+/i, 'INSERT INTO ');
  }

  // Translate SQLite datetime(...) calls to UTC formatted timestamps matching SQLite's YYYY-MM-DD HH:MM:SS
  sql = sql.replace(
    /datetime\(\s*'now'\s*,\s*'([+-]\d+)\s+(hours?|days?|minutes?)'\s*\)/gi,
    (_m, num, unit) =>
      `to_char((NOW() + INTERVAL '${num} ${unit}') AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`
  );
  sql = sql.replace(
    /datetime\(\s*'now'\s*,\s*'([+-])'\s*\|\|\s*\?\s*\|\|\s*'\s*(hours?|days?|minutes?)'\s*\)/gi,
    (_m, sign, unit) => {
      const factor = sign === '-' ? '-1' : '1';
      return `to_char((NOW() + ((?)::integer * ${factor} * INTERVAL '1 ${unit.replace(/s$/i, '')}')) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`;
    }
  );
  sql = sql.replace(
    /datetime\(\s*'now'\s*\)/gi,
    "to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"
  );

  // Replace positional ? outside single-quoted string literals with $1, $2, ...
  let out = '';
  let paramIdx = 1;
  let inSingleQuote = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "'";
        i += 1;
      } else {
        inSingleQuote = !inSingleQuote;
      }
    } else if (ch === '?' && !inSingleQuote) {
      out += `$${paramIdx}`;
      paramIdx += 1;
    } else {
      out += ch;
    }
  }

  if (isInsertOrIgnore && !/ON\s+CONFLICT/i.test(out)) {
    out = `${out.trim().replace(/;$/, '')} ON CONFLICT DO NOTHING`;
  }

  if (appendReturningId && !/RETURNING\s+/i.test(out)) {
    out = `${out.trim().replace(/;$/, '')} RETURNING id`;
  }

  return out;
}

class SqliteDbClient implements DbClient {
  public readonly dialect = 'sqlite' as const;
  private readonly raw: DatabaseSync;

  constructor(databasePath: string) {
    if (databasePath !== ':memory:') {
      fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    }
    this.raw = new DatabaseSync(databasePath);
    this.raw.exec('PRAGMA foreign_keys = ON;');
    if (databasePath !== ':memory:') {
      this.raw.exec('PRAGMA journal_mode = WAL;');
      this.raw.exec('PRAGMA busy_timeout = 5000;');
    }
  }

  private cleanParams(params: SqlParam[]): Array<string | number | null> {
    return params.map((p) => {
      if (p === undefined || p === null) return null;
      if (typeof p === 'boolean') return p ? 1 : 0;
      return p;
    });
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | undefined> {
    return this.raw.prepare(sql).get(...this.cleanParams(params)) as T | undefined;
  }

  async queryAll<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    return this.raw.prepare(sql).all(...this.cleanParams(params)) as T[];
  }

  async execute(sql: string, params: SqlParam[] = []): Promise<{ changes: number }> {
    const res = this.raw.prepare(sql).run(...this.cleanParams(params));
    return { changes: Number(res.changes) };
  }

  async insert(sql: string, params: SqlParam[] = []): Promise<number> {
    const res = this.raw.prepare(sql).run(...this.cleanParams(params));
    return Number(res.lastInsertRowid);
  }

  async transaction<T>(fn: (tx: DbQueryExecutor) => Promise<T>): Promise<T> {
    this.raw.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn(this);
      this.raw.exec('COMMIT;');
      return result;
    } catch (error) {
      try {
        this.raw.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure
      }
      throw error;
    }
  }

  async runMigrations(): Promise<void> {
    const migrationsDir = path.join(__dirname, 'migrations');
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL UNIQUE,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    for (const file of files) {
      const exists = this.raw.prepare('SELECT 1 FROM schema_migrations WHERE filename = ?').get(file);
      if (exists) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      this.raw.exec('BEGIN IMMEDIATE;');
      try {
        this.raw.exec(sql);
        this.raw.prepare('INSERT INTO schema_migrations (filename) VALUES (?)').run(file);
        this.raw.exec('COMMIT;');
      } catch (err) {
        this.raw.exec('ROLLBACK;');
        throw err;
      }
    }
  }

  async close(): Promise<void> {
    this.raw.close();
  }
}

class PostgresDbClient implements DbClient {
  public readonly dialect = 'postgres' as const;
  private readonly pool: pg.Pool;

  constructor(connectionString: string, useSsl: boolean) {
    this.pool = new pg.Pool({
      connectionString,
      ssl: useSsl ? { rejectUnauthorized: false } : false,
      max: 12,
    });
  }

  private cleanParams(params: SqlParam[]): unknown[] {
    return params.map((p) => {
      if (p === undefined || p === null) return null;
      if (typeof p === 'boolean') return p ? 1 : 0;
      return p;
    });
  }

  private wrapRunner(runner: { query: pg.Pool['query'] }): DbQueryExecutor {
    return {
      queryOne: async <T = Record<string, unknown>>(sql: string, params: SqlParam[] = []) => {
        const res = await runner.query(normalizeSqlForPg(sql, false), this.cleanParams(params));
        return res.rows[0] as T | undefined;
      },
      queryAll: async <T = Record<string, unknown>>(sql: string, params: SqlParam[] = []) => {
        const res = await runner.query(normalizeSqlForPg(sql, false), this.cleanParams(params));
        return res.rows as T[];
      },
      execute: async (sql: string, params: SqlParam[] = []) => {
        const res = await runner.query(normalizeSqlForPg(sql, false), this.cleanParams(params));
        return { changes: res.rowCount ?? 0 };
      },
      insert: async (sql: string, params: SqlParam[] = []) => {
        const res = await runner.query(normalizeSqlForPg(sql, true), this.cleanParams(params));
        return Number(res.rows[0]?.id ?? 0);
      },
    };
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | undefined> {
    return this.wrapRunner(this.pool).queryOne<T>(sql, params);
  }

  async queryAll<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    return this.wrapRunner(this.pool).queryAll<T>(sql, params);
  }

  async execute(sql: string, params: SqlParam[] = []): Promise<{ changes: number }> {
    return this.wrapRunner(this.pool).execute(sql, params);
  }

  async insert(sql: string, params: SqlParam[] = []): Promise<number> {
    return this.wrapRunner(this.pool).insert(sql, params);
  }

  async transaction<T>(fn: (tx: DbQueryExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(this.wrapRunner(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async runMigrations(): Promise<void> {
    const migrationsDir = path.join(__dirname, 'migrations_pg');
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id SERIAL PRIMARY KEY,
        filename TEXT NOT NULL UNIQUE,
        applied_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
      );
    `);

    for (const file of files) {
      const existing = await this.pool.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [file]);
      if ((existing.rowCount ?? 0) > 0) continue;

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export function createDbClient(options: {
  databaseUrl?: string;
  databaseSsl?: boolean;
  databasePath: string;
}): DbClient {
  if (options.databaseUrl) {
    return new PostgresDbClient(options.databaseUrl, options.databaseSsl ?? true);
  }
  return new SqliteDbClient(options.databasePath);
}
