/** SELECT over a directory. It becomes an LDAP filter, so the server does the work. */
import { escapeFilter, parseFilter } from './ldap/filter.ts';
import { toFileTime, toGenTime, UAC } from './ad/values.ts';

export interface Sql { attrs: string[]; base?: string; scope: 'base' | 'one' | 'sub'; filter: string; order?: { attr: string; desc: boolean }; limit: number; count: boolean }
export class SqlError extends Error { constructor(m: string, readonly at: number) { super(m); } }
type Tok = { t: 'word' | 'str' | 'num' | 'sym' | 'end'; v: string; at: number };
const CLASSES: Record<string, string> = { users: '(&(objectCategory=person)(objectClass=user))', groups: '(objectClass=group)', computers: '(objectClass=computer)', ous: '(objectClass=organizationalUnit)', contacts: '(objectClass=contact)', people: '(objectClass=person)', objects: '' };
const FILETIME = /^(lastlogon|lastlogontimestamp|pwdlastset|accountexpires|badpasswordtime|lockouttime)$/i, GENTIME = /^(whencreated|whenchanged|createtimestamp|modifytimestamp|pwdchangedtime)$/i;

function lex(s: string): Tok[] {
  const out: Tok[] = []; let i = 0;
  while (i < s.length) {
    const c = s[i]!, at = i;
    if (/\s/.test(c)) { i++; continue; }
    if (s.startsWith('--', i)) { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === "'" || c === '"' || c === '`' || c === '[') { const end = c === '[' ? ']' : c; let v = ''; i++; for (;;) { if (i >= s.length) throw new SqlError('a quote is never closed', at); if (s[i] === end) { if (s[i + 1] === end) { v += end; i += 2; continue; } i++; break; } v += s[i++]; } out.push({ t: c === "'" || (c === '"' && /[=,]/.test(v)) ? 'str' : 'word', v, at }); continue; }
    const w = /^[A-Za-z_][\w.;-]*/.exec(s.slice(i)); if (w) { out.push({ t: 'word', v: w[0], at }); i += w[0].length; continue; }
    const n = /^-?\d+/.exec(s.slice(i)); if (n) { out.push({ t: 'num', v: n[0], at }); i += n[0].length; continue; }
    const y = /^(<>|!=|>=|<=|[=<>(),*;+-])/.exec(s.slice(i)); if (y) { out.push({ t: 'sym', v: y[0], at }); i += y[0].length; continue; }
    throw new SqlError(`"${c}" was not expected`, i);
  }
  out.push({ t: 'end', v: '', at: s.length });
  return out;
}
export function parseSql(text: string, now = Date.now()): Sql {
  const k = lex(text); let i = 0;
  const cur = () => k[i]!, is = (v: string) => cur().t !== 'str' && cur().v.toLowerCase() === v, eat = (v: string) => { if (is(v)) { i++; return true; } return false; };
  const want = (v: string) => { if (!eat(v)) throw new SqlError(`"${v.toUpperCase()}" was expected`, cur().at); };
  const word = (what: string) => { const t = cur(); if (t.t !== 'word') throw new SqlError(`${what} was expected`, t.at); i++; return t.v; };
  want('select');
  const attrs: string[] = []; let count = false;
  if (eat('*')) { /* every attribute */ } else if (is('count') && k[i + 1]?.v === '(') { i += 2; want('*'); want(')'); count = true; } else do attrs.push(word('an attribute')); while (eat(','));
  want('from');
  let base: string | undefined, scope: Sql['scope'] = 'sub', kind = '';
  const from = cur(); i++;
  if (from.t === 'str') base = from.v; else if (from.t === 'word' && from.v.toLowerCase() in CLASSES) { kind = CLASSES[from.v.toLowerCase()]!; if (eat('in')) { const b = cur(); if (b.t !== 'str') throw new SqlError('a DN between quotes was expected', b.at); base = b.v; i++; } } else throw new SqlError('use users, groups, computers, ous, contacts, objects, or a DN between quotes', from.at);
  if (eat('scope')) { const s = word('subtree, onelevel or base').toLowerCase(); const m = ({ subtree: 'sub', sub: 'sub', onelevel: 'one', one: 'one', base: 'base' } as const)[s]; if (!m) throw new SqlError('the scope is subtree, onelevel or base', k[i - 1]!.at); scope = m; }

  const value = (attr: string): string => {
    const t = cur(); i++;
    if (t.t === 'word' && /^(now|getdate)$/i.test(t.v)) {
      want('('); want(')'); let ms = now;
      while (is('-') || is('+') || (cur().t === 'num' && cur().v.startsWith('-'))) { const neg = is('-') || cur().v.startsWith('-'); if (cur().t === 'sym') i++; const n = cur(); if (n.t !== 'num') throw new SqlError('a number was expected', n.at); i++; const u = word('days, hours or minutes').toLowerCase(); const f = /^d/.test(u) ? 864e5 : /^h/.test(u) ? 36e5 : /^m/.test(u) ? 6e4 : 0; if (!f) throw new SqlError('use days, hours or minutes', k[i - 1]!.at); ms += (neg ? -1 : 1) * Math.abs(Number(n.v)) * f; }
      return time(attr, ms);
    }
    if (t.t === 'word' && /^(true|false)$/i.test(t.v)) return t.v.toUpperCase();
    if (t.t !== 'str' && t.t !== 'num') throw new SqlError('a value was expected', t.at);
    if ((FILETIME.test(attr) || GENTIME.test(attr)) && /^\d{4}-\d\d-\d\d/.test(t.v)) { const d = Date.parse(t.v); if (Number.isNaN(d)) throw new SqlError('the date is not valid', t.at); return time(attr, d); }
    return t.v;
  };
  const time = (attr: string, ms: number) => FILETIME.test(attr) ? toFileTime(ms) : toGenTime(ms);
  const or = (): string => { const l = [and()]; while (eat('or')) l.push(and()); return l.length > 1 ? `(|${l.join('')})` : l[0]!; };
  const and = (): string => { const l = [not()]; while (eat('and')) l.push(not()); return l.length > 1 ? `(&${l.join('')})` : l[0]!; };
  const not = (): string => { if (eat('not')) return `(!${not()})`; if (eat('(')) { const f = or(); want(')'); return f; } return cond(); };
  const cond = (): string => {
    const attr = word('an attribute'), e = escapeFilter;
    const special = attr.toLowerCase();
    if (special === 'enabled' || special === 'disabled') { let v = special === 'disabled'; if (eat('=')) { const t = value(''); if (/^(FALSE|0)$/i.test(t)) v = !v; } return v ? `(userAccountControl:1.2.840.113556.1.4.803:=${UAC.disabled})` : `(!(userAccountControl:1.2.840.113556.1.4.803:=${UAC.disabled}))`; }
    if (eat('is')) { const n = eat('not'); want('null'); return n ? `(${attr}=*)` : `(!(${attr}=*))`; }
    const n = eat('not'), wrap = (f: string) => n ? `(!${f})` : f;
    if (eat('like')) { const t = cur(); if (t.t !== 'str') throw new SqlError('a text between quotes was expected', t.at); i++; return wrap(`(${attr}=${e(t.v).replace(/%/g, '*').replace(/\\2a/g, '*').replace(/\*+/g, '*')})`); }
    if (eat('in')) { want('('); const l: string[] = []; do l.push(`(${attr}=${e(value(attr))})`); while (eat(',')); want(')'); return wrap(`(|${l.join('')})`); }
    if (eat('between')) { const a = value(attr); want('and'); return wrap(`(&(${attr}>=${e(a)})(${attr}<=${e(value(attr))}))`); }
    if (eat('has')) { const v = value(attr); if (!/^\d+$/.test(v)) throw new SqlError('HAS needs a number', k[i - 1]!.at); return wrap(`(${attr}:1.2.840.113556.1.4.803:=${v})`); }
    const op = cur(); if (n || op.t !== 'sym' || !['=', '<>', '!=', '>', '<', '>=', '<='].includes(op.v)) throw new SqlError('a comparison was expected, such as =, <>, LIKE, IN or IS NULL', op.at); i++;
    const v = e(value(attr));
    switch (op.v) { case '=': return `(${attr}=${v})`; case '>=': case '<=': return `(${attr}${op.v}${v})`; case '>': return `(&(${attr}>=${v})(!(${attr}=${v})))`; case '<': return `(&(${attr}<=${v})(!(${attr}=${v})))`; default: return `(!(${attr}=${v}))`; }
  };
  let w = eat('where') ? or() : '';
  if (kind) w = w ? `(&${kind}${w})` : kind;
  let order: Sql['order'];
  if (eat('order')) { want('by'); order = { attr: word('an attribute'), desc: false }; if (eat('desc')) order.desc = true; else eat('asc'); }
  let limit = 0; if (eat('limit')) { const n = cur(); if (n.t !== 'num' || Number(n.v) < 1) throw new SqlError('LIMIT needs a positive number', n.at); limit = Number(n.v); i++; }
  eat(';');
  if (cur().t !== 'end') throw new SqlError(`"${cur().v}" was not expected`, cur().at);
  const filter = w || '(objectClass=*)'; parseFilter(filter);
  return { attrs, base, scope, filter, order, limit, count };
}
