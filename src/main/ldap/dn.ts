/** Splits a distinguished name into its parts, respecting escaped commas and quotes. */
export function splitDn(dn: string): string[] {
  const out: string[] = [];
  let cur = '', quoted = false;
  for (let i = 0; i < dn.length; i++) {
    const c = dn[i]!;
    if (c === '\\') { cur += c + (dn[++i] ?? ''); continue; }
    if (c === '"') quoted = !quoted;
    if ((c === ',' || c === ';') && !quoted) { out.push(cur.trimStart()); cur = ''; } else cur += c;
  }
  if (cur || out.length) out.push(cur.trimStart());
  return out;
}
export const parentDn = (dn: string): string => splitDn(dn).slice(1).join(',');
export const rdnOf = (dn: string): string => splitDn(dn)[0] ?? '';
export function unescapeRdn(v: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < v.length; i++) {
    if (v[i] !== '\\') { const cp = v.codePointAt(i)!; bytes.push(...Buffer.from(String.fromCodePoint(cp))); if (cp > 0xffff) i++; continue; }
    const hex = v.slice(i + 1, i + 3);
    if (/^[0-9a-f]{2}$/i.test(hex)) { bytes.push(parseInt(hex, 16)); i += 2; } else { bytes.push(...Buffer.from(v[++i] ?? '')); }
  }
  return Buffer.from(bytes).toString('utf8');
}
/** The readable name at the start of a DN. */
export const nameOf = (dn: string): string => { const r = rdnOf(dn), i = r.indexOf('='); return unescapeRdn(r.slice(i + 1)); };
export function escapeRdn(v: string): string {
  let s = v.replace(/[\\,+"<>;=]/g, '\\$&').replace(/\0/g, '\\00').replace(/\n/g, '\\0A').replace(/\r/g, '\\0D');
  if (/^[ #]/.test(s)) s = '\\' + s;
  if (/[^\\] $/.test(s) || s === ' ') s = s.slice(0, -1) + '\\ ';
  return s;
}
/** Same object? DNs ignore case and spaces after commas. */
export const normDn = (dn: string): string => splitDn(dn).map(p => { const i = p.indexOf('='); return `${p.slice(0, i).trim().toLowerCase()}=${unescapeRdn(p.slice(i + 1).trim()).toLowerCase()}`; }).join('\u0001');
export const sameDn = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase() || normDn(a) === normDn(b);
export const isUnder = (dn: string, base: string): boolean => { const a = normDn(dn), b = normDn(base); return a === b || a.endsWith('\u0001' + b); };
/** contoso.com/People/Ana, easier to read than a DN. */
export function canonical(dn: string): string {
  const p = splitDn(dn), dc = p.filter(x => /^dc=/i.test(x)).map(x => x.slice(3)).join('.');
  return [dc, ...p.filter(x => !/^dc=/i.test(x)).reverse().map(x => unescapeRdn(x.slice(x.indexOf('=') + 1)))].join('/');
}
export const domainOf = (dn: string): string => splitDn(dn).filter(x => /^dc=/i.test(x)).map(x => x.slice(3)).join('.');
