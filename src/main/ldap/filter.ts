import { Writer } from './ber.ts';

export type Filter =
  | { op: '&' | '|'; of: Filter[] } | { op: '!'; not: Filter }
  | { op: '=' | '>=' | '<=' | '~='; attr: string; value: Buffer } | { op: 'has'; attr: string }
  | { op: 'sub'; attr: string; first?: Buffer; any: Buffer[]; last?: Buffer }
  | { op: ':='; attr?: string; rule?: string; dn: boolean; value: Buffer };

/** Escapes a value typed by a person so it can never change the meaning of a filter. */
export const escapeFilter = (v: string): string => v.replace(/[\\*()\0]/g, c => '\\' + c.charCodeAt(0).toString(16).padStart(2, '0'));
export const escapeBytes = (b: Uint8Array): string => [...b].map(x => '\\' + x.toString(16).padStart(2, '0')).join('');

export class FilterError extends Error { constructor(readonly code: string, readonly at: number) { super(`Filter error at ${at + 1}: ${code}`); } }

function bytes(v: string, at: number): Buffer {
  const out: Buffer[] = [];
  let plain = '';
  for (let i = 0; i < v.length; i++) {
    if (v[i] !== '\\') { plain += v[i]; continue; }
    const hex = v.slice(i + 1, i + 3);
    if (!/^[0-9a-f]{2}$/i.test(hex)) throw new FilterError('a backslash needs two hexadecimal digits after it, such as \\2a', at + i);
    out.push(Buffer.from(plain), Buffer.from(hex, 'hex')); plain = ''; i += 2;
  }
  out.push(Buffer.from(plain));
  return Buffer.concat(out);
}

export function parseFilter(text: string): Filter {
  let s = text, i = 0;
  const lead = s.length - s.trimStart().length;
  if (s.trim() && s.trimStart()[0] !== '(') { s = `(${s.trim()})`; }
  const skip = () => { while (/\s/.test(s[i] ?? '')) i++; };
  const one = (depth: number): Filter => {
    if (depth > 200) throw new FilterError('too many nested groups', i);
    skip();
    if (s[i] !== '(') throw new FilterError('an opening parenthesis is missing', i);
    i++; skip();
    const c = s[i];
    let f: Filter;
    if (c === '&' || c === '|') { const of: Filter[] = []; i++; skip(); while (s[i] === '(') { of.push(one(depth + 1)); skip(); } if (!of.length) throw new FilterError(`"${c}" needs at least one condition`, i); f = { op: c, of }; }
    else if (c === '!') { i++; f = { op: '!', not: one(depth + 1) }; skip(); }
    else f = item();
    if (s[i] !== ')') throw new FilterError('a closing parenthesis is missing', i);
    i++;
    return f;
  };
  const item = (): Filter => {
    const from = i;
    while (i < s.length && !'=()'.includes(s[i]!)) i++;
    if (s[i] !== '=') throw new FilterError('an equals sign is missing', i);
    let left = s.slice(from, i), op = '=' as '=' | '>=' | '<=' | '~=' | ':=';
    const last = left.at(-1);
    if (last === '>' || last === '<' || last === '~' || last === ':') { op = `${last}=` as typeof op; left = left.slice(0, -1); }
    left = left.trim();
    const at = ++i;
    while (i < s.length && s[i] !== ')' && s[i] !== '(') i++;
    if (s[i] === '(') throw new FilterError('write a parenthesis inside a value as \\28 or \\29', i);
    const v = s.slice(at, i);
    if (op === ':=') {
      const [attr, ...rest] = left.split(':');
      const dn = rest[0]?.toLowerCase() === 'dn'; if (dn) rest.shift();
      if (rest.length > 1 || (!attr && !rest[0])) throw new FilterError('the matching rule is not valid', from);
      return { op, attr: attr || undefined, rule: rest[0] || undefined, dn, value: bytes(v, at) };
    }
    if (!/^[a-z0-9][a-z0-9.;-]*$/i.test(left)) throw new FilterError(`"${left}" is not a valid attribute name`, from);
    if (op !== '=') return { op, attr: left, value: bytes(v, at) };
    if (v === '*') return { op: 'has', attr: left };
    if (!v.includes('*')) return { op, attr: left, value: bytes(v, at) };
    const p = v.split('*');
    return { op: 'sub', attr: left, first: p[0] ? bytes(p[0], at) : undefined, any: p.slice(1, -1).filter(Boolean).map(x => bytes(x, at)), last: p.at(-1) ? bytes(p.at(-1)!, at) : undefined };
  };
  if (!s.trim()) throw new FilterError('the filter is empty', 0);
  const f = one(0);
  skip();
  if (i < s.length) throw new FilterError('there is text after the end', i + lead);
  return f;
}

export function writeFilter(w: Writer, f: Filter): void {
  const pair = (tag: number, a: string, v: Buffer) => w.seq(x => { x.str(a); x.str(v); }, tag);
  switch (f.op) {
    case '&': w.seq(x => f.of.forEach(y => writeFilter(x, y)), 0xa0); break;
    case '|': w.seq(x => f.of.forEach(y => writeFilter(x, y)), 0xa1); break;
    case '!': w.seq(x => writeFilter(x, f.not), 0xa2); break;
    case '=': pair(0xa3, f.attr, f.value); break;
    case 'sub': w.seq(x => { x.str(f.attr); x.seq(y => { if (f.first) y.str(f.first, 0x80); f.any.forEach(a => y.str(a, 0x81)); if (f.last) y.str(f.last, 0x82); }); }, 0xa4); break;
    case '>=': pair(0xa5, f.attr, f.value); break;
    case '<=': pair(0xa6, f.attr, f.value); break;
    case 'has': w.str(f.attr, 0x87); break;
    case '~=': pair(0xa8, f.attr, f.value); break;
    case ':=': w.seq(x => { if (f.rule) x.str(f.rule, 0x81); if (f.attr) x.str(f.attr, 0x82); x.str(f.value, 0x83); if (f.dn) x.bool(true, 0x84); }, 0xa9); break;
  }
}
