// A small mail server kept in memory, with its own certificate, so that sending can be tested without a mailbox.
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { Writer } from '../src/main/ldap/ber.ts';

/** A certificate that signs itself, valid for the usual names of this computer. */
export function selfSigned(hash: 'sha256' | 'sha384' = 'sha256'): { key: string; cert: string; der: Buffer } {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), oid = (h: string) => (w: Writer) => { w.tlv(6, Buffer.from(h, 'hex')); };
  const alg = (w: Writer) => { w.seq(x => { oid(hash === 'sha256' ? '2a864886f70d01010b' : '2a864886f70d01010c')(x); x.tlv(5, Buffer.alloc(0)); }); }, name = (w: Writer) => { w.seq(x => x.seq(y => y.seq(z => { oid('550403')(z); z.str('localhost', 12); }), 0x31)); };
  const time = (ms: number) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z', now = Date.now();
  const body = new Writer().seq(w => {
    w.seq(x => x.int(2), 0xa0); w.tlv(2, Buffer.concat([Buffer.from([1]), randomBytes(8)])); alg(w); name(w); w.seq(x => { x.str(time(now - 864e5), 23); x.str(time(now + 864e6), 23); }); name(w); w.raw(publicKey.export({ type: 'spki', format: 'der' }));
    w.seq(x => x.seq(y => y.seq(z => { oid('551d11')(z); z.str(new Writer().seq(n => { n.str('localhost', 0x82); n.str(Buffer.from([127, 0, 0, 1]), 0x87); }).done()); })), 0xa3);
  }).done();
  const der = new Writer().seq(w => { w.raw(body); alg(w); w.tlv(3, Buffer.concat([Buffer.from([0]), createSign(hash).update(body).sign(privateKey)])); }).done();
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), cert: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----\n`, der };
}
export interface Mail { from: string; to: string[]; raw: string; secure: boolean; user: string }
export interface FakeSmtp { port: number; mails: Mail[]; /** Largest message it takes. */ max: number; close(): void }
export async function fakeSmtp(mode: 'tls' | 'starttls' | 'none', o: { max?: number; auth?: string } = {}): Promise<FakeSmtp> {
  const pem = selfSigned(), out: FakeSmtp = { port: 0, mails: [], max: o.max ?? 0, close: () => { srv.close(); for (const s of socks) s.destroy(); } }, socks = new Set<net.Socket>();
  const talk = (sock: net.Socket, secure: boolean, greet: boolean) => {
    let buf = '', data = false, login = 0, m: Mail = { from: '', to: [], raw: '', secure, user: '' }; const say = (t: string) => sock.write(`${t}\r\n`); if (greet) say('220 fake ESMTP');
    sock.on('error', () => {}); sock.on('data', d => { buf += d.toString('latin1'); step(); });
    const check = (user: string, pw: string) => { if (pw === 'secreta') { m.user = user; say('235 ok'); } else say('535 5.7.8 bad credentials'); };
    const step = () => {
      if (data) { const i = buf.indexOf('\r\n.\r\n'); if (i < 0) return; m.raw = buf.slice(0, i); buf = buf.slice(i + 5); data = false; out.mails.push(m); m = { from: '', to: [], raw: '', secure, user: m.user }; say('250 queued'); }
      for (let i = buf.indexOf('\r\n'); i >= 0 && !data; i = buf.indexOf('\r\n')) {
        const l = buf.slice(0, i), un = (t: string) => Buffer.from(t, 'base64').toString(); buf = buf.slice(i + 2);
        if (login === 1) { m.user = un(l); login = 2; say('334 UGFzc3dvcmQ6'); } else if (login === 2) { login = 0; check(m.user, un(l)); }
        else if (/^EHLO /.test(l)) say(['250-fake', ...(mode === 'starttls' && !secure ? ['250-STARTTLS'] : []), ...(secure ? [`250-AUTH ${o.auth ?? 'PLAIN LOGIN'}`] : []), `250 SIZE ${out.max}`].join('\r\n'));
        else if (l === 'STARTTLS') { say('220 go'); sock.removeAllListeners('data'); const s = new tls.TLSSocket(sock, { isServer: true, key: pem.key, cert: pem.cert }); talk(s, true, false); return; }
        else if (/^AUTH PLAIN /.test(l)) { const [, u, p] = un(l.slice(11)).split('\0'); check(u!, p!); } else if (l === 'AUTH LOGIN') { login = 1; say('334 VXNlcm5hbWU6'); }
        else if (/^MAIL FROM:/.test(l)) { m.from = /<(.*)>/.exec(l)![1]!; say('250 ok'); } else if (/^RCPT TO:/.test(l)) { const a = /<(.*)>/.exec(l)![1]!; if (a.startsWith('nadie@')) say('550 no such user'); else { m.to.push(a); say('250 ok'); } }
        else if (l === 'DATA') { say('354 go'); data = true; step(); return; } else if (l === 'QUIT') { say('221 bye'); sock.end(); } else say('500 what');
      }
    };
  };
  const on = (s: net.Socket) => { socks.add(s); s.on('close', () => socks.delete(s)); talk(s, mode === 'tls', true); }, srv = mode === 'tls' ? tls.createServer({ key: pem.key, cert: pem.cert }, on) : net.createServer(on);
  srv.on('tlsClientError', () => {}); await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok)); out.port = (srv.address() as AddressInfo).port; return out;
}
/** The parts of a message: name and content. */
export function parts(raw: string): { type: string; name: string; data: Buffer }[] {
  return raw.split(/\r\n--=_\w_[\w-]+(?:--)?/).slice(1).map(p => { const [h, ...b] = p.replace(/^\r\n/, '').split('\r\n\r\n'); return { type: /^Content-Type: ([^;\r]+)/m.exec(h!)?.[1] ?? '', name: /filename="(.*)"/.exec(h!)?.[1] ?? '', data: Buffer.from(b.join(''), 'base64') }; }).filter(p => p.type && !p.type.startsWith('multipart'));
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) { const s = await fakeSmtp('none'); console.log(s.port); setInterval(() => { for (const m of s.mails.splice(0)) console.log(JSON.stringify(m)); }, 100); }
