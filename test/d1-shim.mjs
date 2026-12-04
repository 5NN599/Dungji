// 테스트 전용: Cloudflare D1 과 같은 모양의 가짜 DB (node:sqlite 사용)
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function createD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(join(root, 'worker', 'migrations')).sort()) {
    db.exec(readFileSync(join(root, 'worker', 'migrations', f), 'utf8'));
  }

  const runStmt = (sql, params) => {
    const r = db.prepare(sql).run(...params);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };

  const make = (sql, params) => ({
    sql,
    params,
    bind: (...p) => make(sql, p),
    async first() {
      return db.prepare(sql).get(...params) ?? null;
    },
    async all() {
      return { results: db.prepare(sql).all(...params), success: true };
    },
    async run() {
      return runStmt(sql, params);
    },
  });

  return {
    raw: db,
    prepare: (sql) => make(sql, []),
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const out = stmts.map((s) => runStmt(s.sql, s.params));
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
