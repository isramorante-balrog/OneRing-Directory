import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { newConn } from '../../src/shared/types.ts';
import { emptyDoc, exportBackup, importBackup, mergeDocs, Vault } from '../../src/main/vault.ts';

const noOs = { available: () => false, protect: (b: Buffer) => b, unprotect: (b: Buffer) => b };
const file = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'onering-v-')), 'vault.json');

test('round trip, nothing readable on disk, wrong password refused', async () => {
  const f = file(), v = new Vault(f, noOs);
  await v.create('password', 'correcta-123');
  v.doc!.conns.push(newConn({ name: 'Servidor Secreto', hosts: ['interno.local'], password: 'hunter2', updatedAt: 1 }));
  await v.save();
  const raw = readFileSync(f, 'utf8');
  expect(raw).not.toMatch(/Secreto|interno|hunter2/);
  await v.lock();
  expect(v.doc).toBeNull();
  await expect(v.unlock('incorrecta')).rejects.toThrow('WRONG_PASSWORD');
  await v.unlock('correcta-123');
  expect(v.doc!.conns[0]!.password).toBe('hunter2');
  expect(existsSync(f + '.bak')).toBe(true);
});

test('tampering is detected and an existing vault is never overwritten', async () => {
  const f = file(), v = new Vault(f, noOs);
  await v.create('password', 'correcta-123');
  await expect(new Vault(f, noOs).create('password', 'otra-clave-1')).rejects.toThrow('already exists');
  const j = JSON.parse(readFileSync(f, 'utf8')) as { data: string };
  const b = Buffer.from(j.data, 'base64'); b[40]! ^= 1; j.data = b.toString('base64');
  writeFileSync(f, JSON.stringify(j));
  await expect(new Vault(f, noOs).unlock('correcta-123')).rejects.toThrow();
});

test('two computers sharing a file keep both edits, deletions and a password change', async () => {
  const f = file(), a = new Vault(f, noOs), b = new Vault(f, noOs);
  await a.create('password', 'correcta-123');
  a.doc!.conns.push(newConn({ id: 'x', name: 'x', updatedAt: 1 }), newConn({ id: 'gone', name: 'gone', updatedAt: 1 }));
  await a.save(); await b.unlock('correcta-123');
  b.doc!.conns.push(newConn({ id: 'y', name: 'y', updatedAt: 2 }));
  b.doc!.conns = b.doc!.conns.filter(i => i.id !== 'gone'); b.doc!.deleted['gone'] = 5;
  await b.rewrap('password', 'nueva-clave-9');
  a.doc!.conns[0]!.name = 'x2'; a.doc!.conns[0]!.updatedAt = 3;
  await a.save();
  const c = new Vault(f, noOs);
  await expect(c.unlock('correcta-123')).rejects.toThrow('WRONG_PASSWORD');
  await c.unlock('nueva-clave-9');
  expect(c.doc!.conns.map(i => i.name).sort()).toEqual(['x2', 'y']);
  expect(await b.refresh()).toBe(true);
  expect(b.doc!.conns.find(i => i.id === 'x')!.name).toBe('x2');
});

test('parallel saves do not corrupt the file', async () => {
  const f = file(), v = new Vault(f, noOs);
  await v.create('password', 'correcta-123');
  await Promise.all(Array.from({ length: 25 }, (_x, i) => { v.doc!.conns.push(newConn({ id: String(i), updatedAt: 1 })); return v.save(); }));
  await v.lock(); await v.unlock('correcta-123');
  expect(v.doc!.conns).toHaveLength(25);
});

test('merge keeps the newest edit and does not bring back what was deleted', () => {
  const a = emptyDoc(), b = emptyDoc();
  a.conns = [newConn({ id: 'c', name: 'old', updatedAt: 1 }), newConn({ id: 'd', updatedAt: 4 })];
  b.conns = [newConn({ id: 'c', name: 'new', updatedAt: 9 })]; b.deleted = { d: 5 };
  expect(mergeDocs(a, b).conns.map(x => x.name)).toEqual(['new']);
});

test('backup round trip', async () => {
  const d = emptyDoc(); d.conns.push(newConn({ name: 'uno', updatedAt: 1 }));
  const t = await exportBackup(d, 'respaldo-1');
  expect(t).not.toContain('uno');
  await expect(importBackup(t, 'otra-clave')).rejects.toThrow('WRONG_PASSWORD');
  expect((await importBackup(t, 'respaldo-1')).conns[0]!.name).toBe('uno');
});
