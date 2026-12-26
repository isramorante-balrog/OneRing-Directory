/** The small part of ASN.1 BER that LDAP uses. */
export class Writer {
  private parts: Buffer[] = [];
  raw(b: Buffer): this { this.parts.push(b); return this; }
  tlv(tag: number, body: Buffer): this { this.parts.push(Buffer.from([tag]), length(body.length), body); return this; }
  int(n: number, tag = 0x02): this {
    const out: number[] = [];
    let v = n;
    do { out.unshift(v & 255); v >>= 8; } while (v !== 0 && v !== -1);
    if (n >= 0 && out[0]! & 128) out.unshift(0);
    if (n < 0 && !(out[0]! & 128)) out.unshift(255);
    return this.tlv(tag, Buffer.from(out));
  }
  bool(v: boolean, tag = 0x01): this { return this.tlv(tag, Buffer.from([v ? 255 : 0])); }
  str(v: string | Buffer, tag = 0x04): this { return this.tlv(tag, typeof v === 'string' ? Buffer.from(v, 'utf8') : v); }
  seq(f: (w: Writer) => void, tag = 0x30): this { const w = new Writer(); f(w); return this.tlv(tag, w.done()); }
  done(): Buffer { return Buffer.concat(this.parts); }
}
function length(n: number): Buffer {
  if (n < 128) return Buffer.from([n]);
  const b: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) b.unshift(v & 255);
  return Buffer.from([128 | b.length, ...b]);
}

/** Size of the element at the start of `b`, or 0 when it has not fully arrived. */
export function sizeOf(b: Buffer, at = 0): number {
  if (b.length - at < 2) return 0;
  const first = b[at + 1]!;
  if (first < 128) return b.length - at >= 2 + first ? 2 + first : 0;
  const n = first & 127;
  if (n < 1 || n > 4) throw new Error('Broken LDAP message');
  if (b.length - at < 2 + n) return 0;
  const len = b.readUIntBE(at + 2, n);
  return b.length - at >= 2 + n + len ? 2 + n + len : 0;
}

export class Reader {
  at = 0;
  constructor(readonly b: Buffer) {}
  get more(): boolean { return this.at < this.b.length; }
  peek(): number { return this.b[this.at] ?? -1; }
  /** Reads any element. */
  next(): { tag: number; body: Buffer } {
    const tag = this.b[this.at]!, size = sizeOf(this.b, this.at);
    if (!size) throw new Error('Broken LDAP message');
    const l = this.b[this.at + 1]!, head = l < 128 ? 2 : 2 + (l & 127);
    const body = this.b.subarray(this.at + head, this.at + size);
    this.at += size;
    return { tag, body };
  }
  expect(tag: number): Buffer { const e = this.next(); if (e.tag !== tag) throw new Error(`Broken LDAP message (${e.tag} instead of ${tag})`); return e.body; }
  seq(tag = 0x30): Reader { return new Reader(this.expect(tag)); }
  str(tag = 0x04): string { return this.expect(tag).toString('utf8'); }
  int(tag = 0x02): number { const b = this.expect(tag); return b.length ? b.readIntBE(0, Math.min(b.length, 6)) : 0; }
}
