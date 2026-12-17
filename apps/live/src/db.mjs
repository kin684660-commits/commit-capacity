import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { json, hash } from './protocol.mjs';
export const uid = (prefix = '') => prefix + randomBytes(16).toString('hex');
export function fail(test, code, message = code, status = 400) {
  if (!test) throw Object.assign(new Error(message), { code, status, public: true });
}
// No other DB work may share a transaction while EVM execution awaits a Promise.
// External HTTP is always outside the queue. Reads also go through this gate.
export function openDatabase(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  if (file !== ':memory:') chmodSync(file, 0o600);
  // One process owns both the embedded EVM and crash recovery. Excluding a
  // second writer prevents it from reclassifying a live attempt as abandoned.
  try {
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA locking_mode=EXCLUSIVE;
 PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS trie(k TEXT PRIMARY KEY,v BLOB NOT NULL) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS blocks(height INTEGER PRIMARY KEY,raw BLOB NOT NULL,root TEXT NOT NULL,hash TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS quotes(id TEXT PRIMARY KEY,body TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, qid TEXT UNIQUE NOT NULL, owner TEXT NOT NULL, buyer TEXT NOT NULL UNIQUE COLLATE NOCASE,
   cid INTEGER UNIQUE NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,units INTEGER NOT NULL,
   status TEXT NOT NULL, review INTEGER, created INTEGER NOT NULL, body TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS schedule_idx ON orders(status,start,end);
 CREATE INDEX IF NOT EXISTS future_idx ON orders(end,start);
 CREATE INDEX IF NOT EXISTS owner_idx ON orders(owner,created);
 CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY,oid TEXT NOT NULL REFERENCES orders(id),idx INTEGER NOT NULL,role TEXT NOT NULL,
   started INTEGER NOT NULL,ended INTEGER,body TEXT NOT NULL, UNIQUE(oid,idx,role));
 CREATE TABLE IF NOT EXISTS events(n INTEGER PRIMARY KEY,oid TEXT NOT NULL REFERENCES orders(id),at INTEGER NOT NULL,
   action TEXT NOT NULL, body TEXT NOT NULL,prev TEXT NOT NULL,digest TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS order_events ON events(oid,n);
 PRAGMA user_version=1;`);
  } catch (e) {
    db.close();
    throw e;
  }
  let gate = Promise.resolve();
  const run = (s, ...a) => db.prepare(s).run(...a),
    one = (s, ...a) => db.prepare(s).get(...a),
    all = (s, ...a) => db.prepare(s).all(...a);
  function exclusive(fn) {
    const next = gate.then(fn);
    gate = next.catch(() => {});
    return next;
  }
  function transaction(fn) {
    return exclusive(async () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        db.exec('COMMIT');
        return result;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    });
  }
  const get = (k) => {
    const r = one('SELECT v FROM meta WHERE k=?', k);
    return r && JSON.parse(r.v);
  };
  const put = (k, v) => run('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', k, json(v));
  const load = (id) => {
    const r = one('SELECT body FROM orders WHERE id=?', id);
    return r && JSON.parse(r.body);
  };
  const save = (o) =>
    run('UPDATE orders SET status=?,review=?,body=? WHERE id=?', o.status, o.review ?? null, json(o), o.id);
  function event(o, at, action, data = {}) {
    const prev =
      one('SELECT digest FROM events WHERE oid=? ORDER BY n DESC LIMIT 1', o.id)?.digest ?? o.quote.termsHash;
    const digest = hash({ id: o.id, at, action, data, prev });
    run(
      'INSERT INTO events(oid,at,action,body,prev,digest) VALUES(?,?,?,?,?,?)',
      o.id,
      at,
      action,
      json(data),
      prev,
      digest
    );
    return digest;
  }
  function events(id) {
    return all('SELECT at,action,body,prev,digest FROM events WHERE oid=? ORDER BY n', id).map(
      ({ body, ...e }) => ({ ...e, data: JSON.parse(body) })
    );
  }
  return {
    db,
    run,
    one,
    all,
    exclusive,
    transaction,
    get,
    put,
    load,
    save,
    event,
    events,
    close: () =>
      exclusive(() => {
        db.close();
      }),
  };
}
