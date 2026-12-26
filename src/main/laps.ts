import { fileTime } from './ad/values.ts';

/** Windows LAPS stores: when it was set (8 bytes), size (4), reserved (4) and the text, encrypted for a group of the domain. */
export function lapsBlob(b: Buffer): Buffer {
  const n = b.length < 16 ? -1 : b.readUInt32LE(8); if (n < 1 || b.length < 16 + n) throw new Error('This LAPS password is not in the documented format');
  return b.subarray(16, 16 + n);
}
export async function readLaps(b: Buffer, decrypt: (b: Buffer) => Promise<Buffer>): Promise<{ account: string; password: string; at: number | null }> {
  const text = (await decrypt(lapsBlob(b))).toString('utf16le').replace(/\0+$/, '');
  let j: { n?: string; t?: string; p?: string }; try { j = JSON.parse(text) as typeof j; } catch { j = {}; }
  if (!j.p) throw new Error('This LAPS password is not in the documented format');
  return { account: j.n ?? 'LAPS', password: j.p, at: /^[0-9a-f]{1,16}$/i.test(j.t ?? '') ? fileTime(BigInt(`0x${j.t}`).toString()) : null };
}
