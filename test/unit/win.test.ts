import { expect, test } from 'vitest';
import { WinHost } from '../../src/main/win/index.ts';

test.skipIf(process.platform === 'win32')('elsewhere it says that it needs Windows', async () => { await expect(new WinHost().unprotect(Buffer.alloc(1))).rejects.toThrow(/only works on Windows/); });
test.runIf(process.platform === 'win32')('the Windows helper compiles, encrypts, signs in and reads the log', { timeout: 90000 }, async () => {
  const w = new WinHost(); try {
    // Several at once share one process.
    const text = Buffer.from('Año 2026'), [a, b] = await Promise.all([w.protect('LOCAL=user', text), w.protect('LOCAL=user', text)]); expect(a.includes(text)).toBe(false); expect(await w.unprotect(a)).toEqual(text); expect(await w.unprotect(b)).toEqual(text); expect(w.user).toMatch(/\\/);
    await expect(w.unprotect(Buffer.from('broken'))).rejects.toThrow(/decrypt/);
    const s = await w.session('ldap/dc.demo.test', { username: 'DEMO\\ana', password: 'x' }, true, Buffer.from('tls-server-end-point:x')), t = await s.step(Buffer.alloc(0)); expect(t.done).toBe(false); expect([0x60, 0x4e]).toContain(t.token[0]); // SPNEGO in a domain, plain NTLM outside of one
   
    await expect(s.step(Buffer.from('nonsense'))).rejects.toThrow(); await expect(new Promise((ok, no) => s.wrap(Buffer.from('x'), (x, e) => x ? ok(x) : no(e!)))).rejects.toThrow(); s.free();
    let n = 0; expect(await w.events('', '*', 3, undefined, x => { n++; expect(x).toContain('<EventID'); })).toBe(true); expect(n).toBe(3); await expect(w.events('', '*[', 3, undefined, () => {})).rejects.toThrow();
  } finally { w.close(); }
});
