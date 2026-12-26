// A tiny LDAP v3 server kept in memory, so that the client can be tested on any system without a real directory.
import net from 'node:net';
import { pathToFileURL } from 'node:url';
import { Reader, sizeOf, Writer } from '../src/main/ldap/ber.ts';
import { isUnder, normDn, parentDn } from '../src/main/ldap/dn.ts';

type Attrs = Record<string, string[]>;
export interface Fake { port: number; entries: Map<string, { dn: string; a: Attrs }>; close(): void; drop(): void; searches: number }
const get = (a: Attrs, k: string): string[] => a[Object.keys(a).find(x => x.toLowerCase() === k.toLowerCase()) ?? ''] ?? [];
function match(r: Reader, a: Attrs): boolean {
  const { tag, body } = r.next(), b = new Reader(body), low = (v: string) => v.toLowerCase();
  const pair = (): [string[], string] => { const v = get(a, b.str()); return [v.map(low), low(b.str())]; };
  switch (tag) {
    case 0xa0: { let ok = true; while (b.more) ok = match(b, a) && ok; return ok; }
    case 0xa1: { let ok = false; while (b.more) ok = match(b, a) || ok; return ok; }
    case 0xa2: return !match(b, a);
    case 0xa3: case 0xa8: { const [v, x] = pair(); return v.includes(x); }
    case 0xa5: { const [v, x] = pair(); return v.some(y => y >= x); }
    case 0xa6: { const [v, x] = pair(); return v.some(y => y <= x); }
    case 0x87: return low(body.toString()) === 'objectclass' || get(a, body.toString()).length > 0;
    case 0xa4: { const v = get(a, b.str()).map(low), p = b.seq(), parts: [number, string][] = []; while (p.more) { const e = p.next(); parts.push([e.tag, low(e.body.toString())]); } return v.some(s => { let at = 0; for (const [t, x] of parts) { if (t === 0x80) { if (!s.startsWith(x)) return false; at = x.length; } else if (t === 0x81) { const i = s.indexOf(x, at); if (i < 0) return false; at = i + x.length; } else if (!s.slice(at).endsWith(x)) return false; } return true; }); }
    default: return false;
  }
}
export async function fake(people = 0, password = 'secreta'): Promise<Fake> {
  const base = 'dc=demo,dc=test', entries: Fake['entries'] = new Map(), put = (dn: string, a: Attrs) => entries.set(normDn(dn), { dn, a });
  put(base, { objectClass: ['domain'], dc: ['demo'] }); put(`ou=people,${base}`, { objectClass: ['organizationalUnit'], ou: ['people'] });
  for (let i = 1; i <= people; i++) put(`uid=p${i},ou=people,${base}`, { objectClass: ['inetOrgPerson'], uid: [`p${i}`], cn: [`Persona ${i}`], sn: [String(i)], mail: [`p${i}@demo.test`] });
  const socks = new Set<net.Socket>(), out: Fake = { port: 0, entries, searches: 0, close: () => { server.close(); out.drop(); }, drop: () => { for (const s of socks) s.destroy(); } };
  const server = net.createServer(sock => {
    socks.add(sock); sock.setNoDelay(true); sock.on('close', () => socks.delete(sock)); sock.on('error', () => {});
    let buf: Buffer = Buffer.alloc(0), bound = false, searches = 0, open: { id: number; hits: { dn: string; a: Attrs }[] } | undefined;
    const send = (id: number, f: (w: Writer) => void, cookie?: Buffer) => sock.write(new Writer().seq(w => { w.int(id); f(w); if (cookie) w.seq(c => c.seq(x => { x.str('1.2.840.113556.1.4.319'); x.str(new Writer().seq(v => { v.int(0); v.str(cookie); }).done()); }), 0xa0); }).done());
    const end = (id: number, tag: number, code = 0, text = '', cookie?: Buffer) => send(id, w => w.seq(x => { x.int(code, 0x0a); x.str(''); x.str(text); }, tag), cookie);
    const handle = (b: Buffer) => {
      const m = new Reader(b).seq(), id = m.int(), { tag, body } = m.next(), r = new Reader(body);
      if (tag === 0x60) { r.int(); const user = r.str(), pw = r.str(0x80); bound = !user || pw === password; end(id, 0x61, bound ? 0 : 49); return; }
      if (tag === 0x42) { sock.end(); return; }
      if (tag === 0x63) {
        out.searches++; const dn = r.str(), scope = r.int(0x0a); r.int(0x0a); r.int(); r.int(); r.next(); const at = r.at; r.next(); const want: string[] = [], l = r.seq(); while (l.more) want.push(l.str().toLowerCase());
        if (!dn && scope === 0) { send(id, w => w.seq(x => { x.str(''); x.seq(y => { for (const [k, v] of [['namingContexts', base], ['supportedLDAPVersion', '3'], ['vendorName', 'Demo']] as const) y.seq(z => { z.str(k); z.seq(s => s.str(v), 0x31); }); }); }, 0x64)); end(id, 0x65); return; }
        if (!bound) { end(id, 0x65, 50); return; }
        if (!entries.has(normDn(dn))) { end(id, 0x65, 32); return; }
        let from = 0, search = 0, size = Infinity; if (m.more) { const c = new Reader(m.next().body); while (c.more) { const x = c.seq(); if (x.str() !== '1.2.840.113556.1.4.319') continue; let v = x.next(); if (v.tag === 1) v = x.next(); const p = new Reader(v.body).seq(); size = p.int(); [search = 0, from = 0] = String(p.str()).split(':').map(Number); } }
        // Like OpenLDAP, it keeps the pages of one search per connection. A new search forgets the one before.
        if (search && open?.id !== search) { end(id, 0x65, 2, 'paged results cookie is invalid'); return; }
        const hits = (search ? open!.hits : undefined) ?? (scope === 0 ? [entries.get(normDn(dn))!] : [...entries.values()]).filter(e => (scope === 0 || (scope === 1 ? normDn(parentDn(e.dn)) === normDn(dn) : isUnder(e.dn, dn))) && match(Object.assign(new Reader(body), { at }), e.a)), more = from + size < hits.length;
        search ||= ++searches; if (size !== Infinity) open = more ? { id: search, hits } : undefined;
        for (const e of hits.slice(from, from + size)) send(id, w => w.seq(x => { x.str(e.dn); x.seq(y => { for (const [k, v] of Object.entries(e.a)) if (!want.length || want.includes('*') || want.includes(k.toLowerCase())) y.seq(z => { z.str(k); z.seq(s => v.forEach(i => s.str(i)), 0x31); }); }); }, 0x64));
        end(id, 0x65, 0, '', size === Infinity ? undefined : Buffer.from(more ? `${search}:${from + size}` : '')); return;
      }
      if (tag === 0x66) {
        const e = entries.get(normDn(r.str())); if (!e) { end(id, 0x67, 32); return; }
        const l = r.seq(); while (l.more) { const c = l.seq(), op = c.int(0x0a), a = c.seq(), k = a.str(), s = a.seq(0x31), v: string[] = []; while (s.more) v.push(s.str()); const key = Object.keys(e.a).find(x => x.toLowerCase() === k.toLowerCase()) ?? k, old = e.a[key] ?? [], next = op === 0 ? [...old, ...v] : op === 1 ? v.length ? old.filter(x => !v.includes(x)) : [] : v; if (next.length) e.a[key] = next; else delete e.a[key]; }
        end(id, 0x67); return;
      }
      if (tag === 0x68) { const dn = r.str(), l = r.seq(), a: Attrs = {}; while (l.more) { const x = l.seq(), k = x.str(), s = x.seq(0x31); a[k] = []; while (s.more) a[k].push(s.str()); } if (entries.has(normDn(dn))) { end(id, 0x69, 68); return; } if (!entries.has(normDn(parentDn(dn)))) { end(id, 0x69, 32); return; } put(dn, a); end(id, 0x69); return; }
      if (tag === 0x4a) { end(id, 0x6b, entries.delete(normDn(body.toString())) ? 0 : 32); return; }
      if (tag === 0x77) { end(id, 0x78, 2, 'not supported'); }
    };
    sock.on('data', d => { buf = Buffer.concat([buf, d as Buffer]); for (let n = sizeOf(buf); n; n = sizeOf(buf)) { const b = buf.subarray(0, n); buf = buf.subarray(n); handle(b); } });
  });
  await new Promise<void>(ok => server.listen(Number(process.env.FAKE_PORT ?? 0), '127.0.0.1', ok));
  out.port = (server.address() as net.AddressInfo).port; return out;
}
// Started on its own by the end-to-end tests. It prints its port and ends with its parent.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { const f = await fake(Number(process.argv[2] ?? 2500)); console.log(f.port); process.stdin.on('data', () => f.drop()).on('close', () => process.exit()); }
