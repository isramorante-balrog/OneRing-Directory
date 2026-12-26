import type { Mod } from './ldap/client.ts';
export type LdifOp =
  | { op: 'add'; dn: string; attrs: Record<string, (string | Buffer)[]> } | { op: 'delete'; dn: string } | { op: 'modify'; dn: string; mods: Mod[] }
  | { op: 'rename'; dn: string; rdn: string; parent?: string };

const safe = (v: string): boolean => /^[\x21-\x39\x3b\x3d-\x7e][\x20-\x7e]*$/.test(v) && !v.endsWith(' ');
export function line(k: string, v: string | Buffer): string {
  const s = typeof v === 'string' ? v : v.toString('utf8'), plain = typeof v === 'string' || Buffer.from(s).equals(v);
  const t = v.length === 0 ? `${k}:` : plain && safe(s) ? `${k}: ${s}` : `${k}:: ${Buffer.from(v as string).toString('base64')}`;
  return t.length <= 76 ? t : [t.slice(0, 76), ...(t.slice(76).match(/.{1,75}/g) ?? []).map(x => ' ' + x)].join('\n');
}
export function writeLdif(ops: LdifOp[]): string {
  return 'version: 1\n\n' + ops.map(o => {
    const l = [line('dn', o.dn)];
    if (o.op === 'add') { l.push('changetype: add'); for (const [k, v] of Object.entries(o.attrs)) for (const x of v) l.push(line(k, x)); }
    if (o.op === 'delete') l.push('changetype: delete');
    if (o.op === 'rename') { l.push('changetype: modrdn', line('newrdn', o.rdn), 'deleteoldrdn: 1'); if (o.parent !== undefined) l.push(line('newsuperior', o.parent)); }
    if (o.op === 'modify') { l.push('changetype: modify'); for (const m of o.mods) { l.push(`${m.op}: ${m.attr}`); for (const v of m.values) l.push(line(m.attr, v)); l.push('-'); } }
    return l.join('\n') + '\n';
  }).join('\n');
}
export function parseLdif(text: string): LdifOp[] {
  const ops: LdifOp[] = [], src = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let block: { k: string; v: string | Buffer; n: number }[] = [];
  const bad = (n: number, why: string): never => { throw new Error(`LDIF line ${n}: ${why}`); };
  const s = (v: string | Buffer) => v.toString();
  const flush = () => {
    const b = block; block = [];
    if (b[0] && b[0].k.toLowerCase() === 'version') b.shift();
    if (!b.length) return;
    if (b[0]!.k.toLowerCase() !== 'dn') bad(b[0]!.n, 'an entry must start with "dn:"');
    const dn = s(b[0]!.v); let i = 1;
    while (b[i]?.k.toLowerCase() === 'control') i++;
    const type = b[i]?.k.toLowerCase() === 'changetype' ? s(b[i++]!.v).toLowerCase() : 'add', rest = b.slice(i);
    if (type === 'add') { const attrs: Record<string, (string | Buffer)[]> = {}; for (const x of rest) (attrs[x.k] ??= []).push(x.v); if (!rest.length) bad(b[0]!.n, 'the entry has no attributes'); ops.push({ op: 'add', dn, attrs }); }
    else if (type === 'delete') ops.push({ op: 'delete', dn });
    else if (type === 'modrdn' || type === 'moddn') { const g = (k: string) => rest.find(x => x.k.toLowerCase() === k)?.v; const r = g('newrdn'); if (r === undefined) bad(b[0]!.n, 'newrdn is missing'); const p = g('newsuperior'); ops.push({ op: 'rename', dn, rdn: s(r!), parent: p === undefined ? undefined : s(p) }); }
    else if (type === 'modify') {
      const mods: Mod[] = []; let cur: Mod | null = null;
      for (const x of rest) { if (x.k === '-') { cur = null; continue; } if (!cur) { const op = x.k.toLowerCase(); if (op !== 'add' && op !== 'delete' && op !== 'replace') return bad(x.n, `"${x.k}" is not add, delete or replace`); cur = { op, attr: s(x.v), values: [] }; mods.push(cur); } else { if (x.k.toLowerCase() !== cur.attr.toLowerCase()) bad(x.n, `expected "${cur.attr}" but found "${x.k}"`); cur.values.push(x.v); } }
      if (!mods.length) bad(b[0]!.n, 'there is nothing to modify');
      ops.push({ op: 'modify', dn, mods });
    } else bad(b[0]!.n, `unknown changetype "${type}"`);
  };
  let cur: { t: string; n: number } | null = null;
  const take = () => {
    if (!cur) return; const { t, n } = cur; cur = null;
    if (t.startsWith('#')) return;
    if (t === '-') { block.push({ k: '-', v: '', n }); return; }
    const i = t.indexOf(':'); if (i < 1) bad(n, 'a colon is missing');
    const k = t.slice(0, i);
    if (t[i + 1] === ':') { const v = t.slice(i + 2).trim(); if (!/^[A-Za-z0-9+/=]*$/.test(v)) bad(n, 'the base64 value is not valid'); block.push({ k, v: Buffer.from(v, 'base64'), n }); }
    else if (t[i + 1] === '<') bad(n, 'values from files or addresses are not supported');
    else block.push({ k, v: t.slice(i + 1).replace(/^ +/, ''), n });
  };
  src.forEach((t, i) => { if (/^ /.test(t) && cur) { cur.t += t.slice(1); return; } take(); if (!t.trim()) flush(); else cur = { t, n: i + 1 }; });
  take(); flush();
  return ops;
}
