/**
 * NTLMv2 with signing and sealing (MS-NLMP), so that a domain controller without
 * a certificate can still be used without sending anything readable over the network.
 * MD4 and RC4 are written here because current OpenSSL builds no longer include them.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';

export function md4(data: Buffer): Buffer {
  const rot = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  const len = data.length, pad = Buffer.alloc(((len + 72) >> 6) << 6);
  data.copy(pad); pad[len] = 0x80; pad.writeUInt32LE((len << 3) >>> 0, pad.length - 8); pad.writeUInt32LE(Math.floor(len / 0x20000000), pad.length - 4);
  let a = 0x67452301, b = 0xefcdab89 | 0, c = 0x98badcfe | 0, d = 0x10325476;
  for (let o = 0; o < pad.length; o += 64) {
    const x = Array.from({ length: 16 }, (_v, i) => pad.readInt32LE(o + i * 4));
    const [aa, bb, cc, dd] = [a, b, c, d];
    const round = (order: number[], shifts: number[], add: number, f: (x: number, y: number, z: number) => number) => order.forEach((k, i) => {
      const t = rot((a + f(b, c, d) + x[k]! + add) | 0, shifts[i % 4]!);
      a = d; d = c; c = b; b = t;
    });
    round([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [3, 7, 11, 19], 0, (p, q, r) => (p & q) | (~p & r));
    round([0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15], [3, 5, 9, 13], 0x5a827999, (p, q, r) => (p & q) | (p & r) | (q & r));
    round([0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15], [3, 9, 11, 15], 0x6ed9eba1, (p, q, r) => p ^ q ^ r);
    a = (a + aa) | 0; b = (b + bb) | 0; c = (c + cc) | 0; d = (d + dd) | 0;
  }
  const out = Buffer.alloc(16);
  [a, b, c, d].forEach((v, i) => out.writeInt32LE(v, i * 4));
  return out;
}
export class Rc4 {
  private s = Uint8Array.from({ length: 256 }, (_v, i) => i); private i = 0; private j = 0;
  constructor(key: Buffer) { for (let i = 0, j = 0; i < 256; i++) { j = (j + this.s[i]! + key[i % key.length]!) & 255; [this.s[i], this.s[j]] = [this.s[j]!, this.s[i]!]; } }
  run(b: Buffer): Buffer {
    const out = Buffer.allocUnsafe(b.length), s = this.s;
    let { i, j } = this;
    for (let k = 0; k < b.length; k++) { i = (i + 1) & 255; const x = s[i]!; j = (j + x) & 255; const y = s[j]!; s[i] = y; s[j] = x; out[k] = b[k]! ^ s[(x + y) & 255]!; }
    this.i = i; this.j = j;
    return out;
  }
}
const md5 = (...b: Buffer[]) => createHash('md5').update(Buffer.concat(b)).digest();
const hmac = (k: Buffer, ...b: Buffer[]) => createHmac('md5', k).update(Buffer.concat(b)).digest();
const u16 = (s: string) => Buffer.from(s, 'utf16le');
const SIG = Buffer.from('NTLMSSP\0', 'latin1');
// Unicode, sign, seal, NTLM, always sign, extended security, target info, version, 128 bit, key exchange, 56 bit.
const FLAGS = 0xe2888235;

export function negotiate(): Buffer {
  const b = Buffer.alloc(40);
  SIG.copy(b); b.writeUInt32LE(1, 8); b.writeUInt32LE(FLAGS, 12);
  b.writeUInt32LE(40, 20); b.writeUInt32LE(40, 28);
  Buffer.from([10, 0, 0x61, 0x4a, 0, 0, 0, 15]).copy(b, 32);
  return b;
}
export const ntHash = (password: string): Buffer => md4(u16(password));
export function ntlmv2(user: string, domain: string, password: string): Buffer { return hmac(ntHash(password), u16(user.toUpperCase() + domain)); }

export interface Sealer { wrap(b: Buffer): Buffer; unwrap(b: Buffer): Buffer }

/** Answers the challenge and returns the keys that protect everything after it. */
export function authenticate(type1: Buffer, type2: Buffer, user: string, domain: string, password: string, host: string): { token: Buffer; sealer: Sealer } {
  if (type2.length < 48 || !type2.subarray(0, 8).equals(SIG) || type2.readUInt32LE(8) !== 2) throw new Error('The server did not answer with NTLM');
  const flags = type2.readUInt32LE(20) & FLAGS;
  // Refuse anything weaker: without these flags the traffic would be readable.
  const need = 0x20000000 | 0x40000000 | 0x80000 | 0x20 | 0x10;
  if ((flags & need) !== need) throw new Error('The server does not offer strong NTLM encryption');
  const challenge = type2.subarray(24, 32);
  const infoLen = type2.readUInt16LE(40), infoAt = type2.readUInt32LE(44);
  const pairs: [number, Buffer][] = [];
  const info = type2.subarray(infoAt, infoAt + infoLen);
  for (let i = 0; i + 4 <= info.length;) { const id = info.readUInt16LE(i), n = info.readUInt16LE(i + 2); if (!id) break; pairs.push([id, info.subarray(i + 4, i + 4 + n)]); i += 4 + n; }
  const stamp = pairs.find(p => p[0] === 7)?.[1];
  const time = stamp ?? (() => { const t = Buffer.alloc(8); t.writeBigUInt64LE((BigInt(Date.now()) + 11644473600000n) * 10000n); return t; })();
  if (stamp) { const v = pairs.find(p => p[0] === 6); const f = Buffer.alloc(4); f.writeUInt32LE((v ? v[1].readUInt32LE(0) : 0) | 2); if (v) v[1] = f; else pairs.push([6, f]); }
  pairs.push([9, u16(`ldap/${host}`)], [10, Buffer.alloc(16)]);
  const target = Buffer.concat([...pairs.map(([id, v]) => { const h = Buffer.alloc(4); h.writeUInt16LE(id); h.writeUInt16LE(v.length, 2); return Buffer.concat([h, v]); }), Buffer.alloc(4)]);
  const key = ntlmv2(user, domain, password), nonce = randomBytes(8);
  const temp = Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 0]), time, nonce, Buffer.alloc(4), target, Buffer.alloc(4)]);
  const proof = hmac(key, challenge, temp), nt = Buffer.concat([proof, temp]);
  const lm = stamp ? Buffer.alloc(24) : Buffer.concat([hmac(key, challenge, nonce), nonce]);
  const base = hmac(key, proof), session = randomBytes(16);
  const fields = [lm, nt, u16(domain), u16(user), u16('ONERING'), new Rc4(base).run(session)];
  const head = Buffer.alloc(88);
  SIG.copy(head); head.writeUInt32LE(3, 8);
  let at = 88;
  fields.forEach((f, i) => { head.writeUInt16LE(f.length, 12 + i * 8); head.writeUInt16LE(f.length, 14 + i * 8); head.writeUInt32LE(at, 16 + i * 8); at += f.length; });
  head.writeUInt32LE(flags >>> 0, 60);
  Buffer.from([10, 0, 0x61, 0x4a, 0, 0, 0, 15]).copy(head, 64);
  const token = Buffer.concat([head, ...fields]);
  hmac(session, type1, type2, token).copy(token, 72);
  return { token, sealer: sealer(session) };
}
function sealer(session: Buffer): Sealer {
  const k = (t: string) => md5(session, Buffer.from(`session key to ${t} key magic constant\0`, 'latin1'));
  const signC = k('client-to-server signing'), signS = k('server-to-client signing');
  const out = new Rc4(k('client-to-server sealing')), inn = new Rc4(k('server-to-client sealing'));
  let sent = 0, got = 0;
  const num = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
  return {
    wrap(b) { const seq = num(sent++), body = out.run(b); return Buffer.concat([num(1), out.run(hmac(signC, seq, b).subarray(0, 8)), seq, body]); },
    unwrap(b) {
      if (b.length < 16) throw new Error('Broken encrypted message');
      const seq = num(got++), body = inn.run(b.subarray(16)), sum = inn.run(hmac(signS, seq, body).subarray(0, 8));
      if (!sum.equals(b.subarray(4, 12)) || !seq.equals(b.subarray(12, 16))) throw new Error('A message was altered on the way, so the connection was closed');
      return body;
    },
  };
}
