import type { Cell, Col, ObjKind, Ref } from '../shared/types.ts';
import type { Directory } from './directory.ts';
import { stamp } from './export.ts';
import { nameOf } from './ldap/dn.ts';
import { escapeBytes } from './ldap/filter.ts';
import { guidText, Obj, sidBytes } from './ad/values.ts';

/** One event of the security log of a domain controller. */
export interface LogEvent { id: number; at: number; computer: string; data: Record<string, string> }
/** One change, or one failed sign-in, in words. */
export interface Deed { at: number; who: string; what: string; name: string; detail: string; from: string; dc: string; dn: string; sid: string; kind: ObjKind }

const unescape = (s: string): string => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_m, h: string | undefined, d: string | undefined, n: string | undefined) => n ? { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[n.toLowerCase()]! : String.fromCodePoint(h ? parseInt(h, 16) : Number(d)));
export function readEvent(xml: string): LogEvent {
  const data: Record<string, string> = {}, one = (r: RegExp) => unescape(r.exec(xml)?.[1] ?? '');
  for (const m of xml.matchAll(/<Data Name=(["'])(.*?)\1\s*(?:\/>|>([\s\S]*?)<\/Data>)/g)) data[m[2]!] = unescape(m[3] ?? '');
  // Clearing the log is told in another part of the event, with an element for each value.
  const user = /<UserData>([\s\S]*?)<\/UserData>/.exec(xml)?.[1]; if (user) for (const m of user.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) data[m[1]!] = unescape(m[2]!);
  return { id: Number(one(/<EventID[^>]*>(\d+)</)), at: Date.parse(one(/<TimeCreated SystemTime=["']([^"']+)/)) || 0, computer: one(/<Computer>([^<]*)</), data };
}

type Words = [string, string];
const GROUP: Record<string, number[]> = { made: [4727, 4731, 4754, 4744, 4749, 4759], changed: [4735, 4737, 4755, 4745, 4750, 4760, 4764], deleted: [4730, 4734, 4758, 4748, 4753, 4763], joined: [4728, 4732, 4756, 4746, 4751, 4761], left: [4729, 4733, 4757, 4747, 4752, 4762] };
const WORDS: Record<number, Words> = {
  4720: ['Creó el usuario', 'Created the user'], 4722: ['Habilitó la cuenta', 'Enabled the account'], 4723: ['Cambió su propia contraseña', 'Changed their own password'], 4724: ['Restableció la contraseña', 'Reset the password'], 4725: ['Deshabilitó la cuenta', 'Disabled the account'], 4726: ['Borró el usuario', 'Deleted the user'], 4738: ['Modificó el usuario', 'Changed the user'],
  4740: ['Cuenta bloqueada', 'Account locked out'], 4767: ['Desbloqueó la cuenta', 'Unlocked the account'], 4781: ['Cambió el nombre de la cuenta', 'Renamed the account'], 4741: ['Creó el equipo', 'Created the computer'], 4742: ['Modificó el equipo', 'Changed the computer'], 4743: ['Borró el equipo', 'Deleted the computer'],
  5136: ['Modificó un atributo', 'Changed an attribute'], 5137: ['Creó el objeto', 'Created the object'], 5138: ['Recuperó el objeto', 'Restored the object'], 5139: ['Movió el objeto', 'Moved the object'], 5141: ['Borró el objeto', 'Deleted the object'],
  4719: ['Cambió la directiva de auditoría', 'Changed the audit policy'], 4739: ['Cambió la directiva del dominio', 'Changed the domain policy'], 4713: ['Cambió la directiva de Kerberos', 'Changed the Kerberos policy'], 1102: ['Vació el registro de seguridad', 'Cleared the security log'],
  4625: ['Inicio de sesión fallido', 'Failed sign-in'], 4771: ['Inicio de sesión fallido (Kerberos)', 'Failed sign-in (Kerberos)'],
};
for (const [k, w] of Object.entries({ made: ['Creó el grupo', 'Created the group'], changed: ['Modificó el grupo', 'Changed the group'], deleted: ['Borró el grupo', 'Deleted the group'], joined: ['Agregó al grupo', 'Added to the group'], left: ['Quitó del grupo', 'Removed from the group'] } satisfies Record<string, Words>)) for (const id of GROUP[k]!) WORDS[id] = w;
const FAILED: Record<string, Words> = {
  '0xc000006a': ['Contraseña incorrecta', 'Wrong password'], '0xc0000064': ['El usuario no existe', 'The user does not exist'], '0xc0000234': ['Cuenta bloqueada', 'Account locked'], '0xc0000072': ['Cuenta deshabilitada', 'Account disabled'], '0xc0000193': ['Cuenta vencida', 'Account expired'], '0xc0000071': ['Contraseña vencida', 'Password expired'], '0xc000006f': ['Fuera de horario', 'Outside of allowed hours'], '0xc0000070': ['Equipo no permitido', 'Computer not allowed'], '0xc0000224': ['Debe cambiar la contraseña', 'Must change the password'],
  '0x18': ['Contraseña incorrecta', 'Wrong password'], '0x12': ['Cuenta deshabilitada, vencida o bloqueada', 'Account disabled, expired or locked'], '0x17': ['Contraseña vencida', 'Password expired'], '0x25': ['El reloj del equipo no coincide', 'The clock of the computer does not match'],
};
/** What each report asks the log for. */
export const TOPICS = {
  accounts: [4720, 4722, 4725, 4726, 4738, 4781, 4741, 4742, 4743], groups: Object.values(GROUP).flat(), passwords: [4723, 4724], lockouts: [4740, 4767], objects: [5136, 5137, 5138, 5139, 5141], policy: [4719, 4739, 4713, 1102, 5136, 5137, 5141], failed: [4625, 4771],
} satisfies Record<string, number[]>;
export type Topic = keyof typeof TOPICS | 'all';
const idsOf = (t: Topic): number[] => t === 'all' ? [...new Set([...TOPICS.accounts, ...TOPICS.groups, ...TOPICS.passwords, ...TOPICS.lockouts, ...TOPICS.objects, ...TOPICS.policy])] : TOPICS[t];

/** Windows accepts about twenty conditions in a query, so neighbours travel as a range and are told apart here. */
export function ranges(ids: number[], max = 10): [number, number][] {
  const out: [number, number][] = []; for (const i of [...ids].sort((a, b) => a - b)) { const l = out.at(-1); if (l && i - l[1] <= 1) l[1] = i; else out.push([i, i]); }
  while (out.length > max) { let at = 1; for (let i = 1; i < out.length; i++) if (out[i]![0] - out[i - 1]![1] < out[at]![0] - out[at - 1]![1]) at = i; out[at - 1]![1] = out[at]![1]; out.splice(at, 1); }
  return out;
}
const quoted = (v: string): string | null => !v.includes("'") ? `'${v}'` : !v.includes('"') ? `"${v}"` : null;
export function logQuery(ids: number[], ms: number, about?: { dn: string; sid: string; guid: string }): string {
  const when = `*[System[(${ranges(ids).map(([a, b]) => a === b ? `EventID=${a}` : `(EventID>=${a} and EventID<=${b})`).join(' or ')}) and TimeCreated[timediff(@SystemTime) <= ${Math.round(ms)}]]]`; if (!about) return when;
  const is = (n: string, v: string) => { const q = v && quoted(v); return q ? [`Data[@Name='${n}']=${q}`] : []; };
  return `${when} and *[EventData[${[...is('ObjectDN', about.dn), ...is('NewObjectDN', about.dn), ...is('ObjectGUID', about.guid && `{${about.guid}}`), ...is('TargetSid', about.sid), ...is('MemberSid', about.sid)].join(' or ')}]]`;
}

const CLASS: Record<string, ObjKind> = { user: 'user', inetOrgPerson: 'user', group: 'group', computer: 'computer', organizationalUnit: 'ou', container: 'container', contact: 'contact', groupPolicyContainer: 'gpo', domainDNS: 'domain' };
const empty = (v: string | undefined): boolean => !v || v === '-' || v === '%%1793';
/** These carry passwords, and some servers write them down as they are. */
const HIDE = /pwd|password|lapsencrypted/i;
const SKIP = /^(Subject|Target|Caller|PrivilegeList|SamAccountName$|Dummy|ComputerAccountChange)/;
/** Turns events into deeds. The old and the new value of one attribute arrive as two events and leave as one line. */
export function readDeeds(l: LogEvent[], es: boolean): Deed[] {
  const out: Deed[] = [], pairs = new Map<string, { d: Deed; old: string[]; now: string[] }>(), T = (w: Words) => w[es ? 0 : 1], ip = (v: string | undefined) => (v ?? '').replace(/^::ffff:/i, '').replace(/^-$/, '');
  for (const e of l) {
    const v = e.data, w = WORDS[e.id]; if (!w) continue;
    const actor = empty(v['SubjectUserName']) ? '' : `${empty(v['SubjectDomainName']) ? '' : `${v['SubjectDomainName']}\\`}${v['SubjectUserName']}`;
    // Every computer renews its own password every month, and that is not a change made by anyone.
    if (e.id === 4742 && (v['SubjectUserSid'] === 'S-1-5-7' || v['SubjectUserSid'] === v['TargetSid'] || v['SubjectUserSid'] === 'S-1-5-18')) continue;
    const d: Deed = { at: e.at, who: actor, what: T(w), name: v['TargetUserName'] ?? '', detail: '', from: ip(v['IpAddress']), dc: e.computer, dn: '', sid: empty(v['TargetSid']) ? '' : v['TargetSid']!, kind: TOPICS.groups.includes(e.id) ? 'group' : e.id >= 4741 && e.id <= 4743 || /\$$/.test(v['TargetUserName'] ?? '') ? 'computer' : 'user' };
    if (e.id >= 5136 && e.id <= 5141) {
      d.dn = v['ObjectDN'] ?? v['NewObjectDN'] ?? ''; d.kind = CLASS[v['ObjectClass'] ?? ''] ?? 'other'; d.name = nameOf(d.dn); d.sid = '';
      if (e.id === 5139) d.detail = `${v['OldObjectDN'] ?? ''} → ${v['NewObjectDN'] ?? ''}`;
      if (e.id === 5136) {
        const attr = v['AttributeLDAPDisplayName'] ?? '', k = [e.computer, v['OpCorrelationID'] || String(e.at), d.dn, attr].join('|'), p = pairs.get(k) ?? { d, old: [], now: [] };
        if (!pairs.has(k)) { pairs.set(k, p); out.push(d); } (v['OperationType'] === '%%14675' ? p.old : p.now).push(HIDE.test(attr) ? '••••' : v['AttributeValue'] ?? '');
        const cut = (x: string[]) => { const t = x.join('; '); return t.length > 500 ? `${t.slice(0, 500)}…` : t; };
        p.d.detail = `${attr}: ${p.old.length ? `${cut(p.old)} → ` : ''}${p.now.length ? cut(p.now) : es ? '(vacío)' : '(empty)'}`; continue;
      }
    } else if (GROUP['joined']!.includes(e.id) || GROUP['left']!.includes(e.id)) d.detail = empty(v['MemberName']) ? v['MemberSid'] ?? '' : nameOf(v['MemberName']!);
    else if (e.id === 4740) { d.who = ''; d.from = v['TargetDomainName'] ?? ''; d.detail = d.from ? es ? `Desde el equipo ${d.from}` : `From computer ${d.from}` : ''; }
    else if (e.id === 4781) { d.name = v['NewTargetUserName'] ?? ''; d.detail = `${v['OldTargetUserName'] ?? ''} → ${d.name}`; }
    else if (e.id === 4625 || e.id === 4771) { d.who = ''; const c = (e.id === 4625 ? empty(v['SubStatus']) || v['SubStatus'] === '0x0' ? v['Status'] : v['SubStatus'] : v['Status'])?.toLowerCase() ?? ''; d.detail = FAILED[c] ? T(FAILED[c]) : c; d.from = [empty(v['WorkstationName']) ? '' : v['WorkstationName'], d.from].filter(Boolean).join(' · '); }
    else if (e.id === 1102) { d.name = e.computer; d.kind = 'computer'; d.sid = ''; }
    else if ([4738, 4742, 4735, 4737, 4755, 4739].includes(e.id)) { d.detail = Object.entries(v).filter(([k, x]) => !SKIP.test(k) && !empty(x) && !/^\s*%%/.test(x)).map(([k, x]) => `${k}: ${x}`).join('; '); if (e.id === 4739) { d.name = v['DomainName'] ?? ''; d.kind = 'domain'; d.sid = ''; } }
    out.push(d);
  }
  return out.sort((a, b) => b.at - a.at);
}

export const WHO_COLS: Col[] = ([['at', 'Fecha', 'Date', 'date'], ['who', 'Quién lo hizo', 'Who did it', 'text'], ['what', 'Qué hizo', 'What they did', 'text'], ['name', 'Sobre qué', 'On what', 'text'], ['detail', 'Detalle', 'Detail', 'text'], ['from', 'Desde', 'From', 'text'], ['dc', 'Controlador', 'Domain controller', 'text']] as const).map(([key, es, en, type]) => ({ key, es, en, type }));
export const deedCells = (d: Deed): Cell[] => [d.at, d.who, d.what, d.name, d.detail, d.from, d.dc];
const MAX = 200000;

/** Asks every controller, because each one only writes down what it did itself. */
export async function whoDid(dir: Directory, topic: Topic, days: number, es: boolean, o: { about?: Obj; signal?: AbortSignal; max?: number } = {}): Promise<{ deeds: Deed[]; notes: string[] }> {
  const ids = idsOf(topic), wanted = new Set(ids), found: LogEvent[] = [], notes: string[] = [], T = (a: string, b: string) => es ? a : b, since = Date.now() - days * 864e5;
  const about = o.about && { dn: o.about.dn, sid: o.about.sid() ?? '', guid: guidText(o.about.raw('objectGUID') ?? Buffer.alloc(16)) }, query = logQuery(ids, days * 864e5, about), dcs = (await dir.domainControllers()).filter(d => d.host); let failed = 0, last: unknown;
  await Promise.all(dcs.map(async ({ host }) => {
    try {
      const cut = await dir.events(host, query, o.max ?? MAX, x => { const e = readEvent(x); if (wanted.has(e.id)) found.push(e); }, o.signal);
      if (cut) notes.push(T(`${host}: hay más movimientos de los que caben aquí. Se muestran los más recientes.`, `${host}: there are more movements than fit here. The most recent ones are shown.`));
      let first = 0; await dir.events(host, '*', 1, x => { first = readEvent(x).at; }, o.signal, true);
      // The log has a fixed size, so what happened before its first event is gone. An auditor has to know.
      if (first > since) notes.push(T(`${host}: su registro solo llega hasta el ${stamp(first)}.`, `${host}: its log only goes back to ${stamp(first)}.`));
    } catch (e) { if (o.signal?.aborted) throw e; failed++; last = e; notes.push(`${host}: ${e instanceof Error ? e.message : String(e)}`); }
  }));
  if (failed && failed === dcs.length) throw last;
  let deeds = readDeeds(found, es); if (topic === 'policy') deeds = deeds.filter(d => !d.dn || d.kind === 'gpo' || d.kind === 'domain');
  const sids = [...new Set(deeds.filter(d => !d.dn && /^S-1-5-(21|32)-/.test(d.sid)).map(d => d.sid))], known = new Map<string, Obj>();
  for (let i = 0; i < sids.length; i += 100) for (const x of await dir.all({ base: dir.info.base!, filter: `(|${sids.slice(i, i + 100).map(s => `(objectSid=${escapeBytes(sidBytes(s))})`).join('')})`, attrs: ['objectSid', 'objectClass', 'userAccountControl'], signal: o.signal }).catch(() => [])) known.set(x.sid() ?? '', x);
  for (const d of deeds) { const x = known.get(d.sid); if (x) { d.dn = x.dn; d.kind = x.kind; } }
  if (!deeds.length && !failed) notes.push(T('No hay movimientos en ese periodo. Si esperabas alguno, revisa que la auditoría de los controladores esté encendida: el manual explica cómo.', 'There are no movements in that period. If you expected any, check that auditing is on in the controllers: the manual explains how.'));
  return { deeds, notes };
}
export type WhoRow = Pick<Deed, 'at' | 'who' | 'what' | 'detail' | 'from' | 'dc'>;
export async function whoTouched(dir: Directory, ref: Ref, days: number, es: boolean): Promise<{ rows: WhoRow[]; notes: string[] }> {
  const x = await dir.read(ref.dn, ['objectSid', 'objectGUID', 'objectClass']); if (!x) throw new Error('This object no longer exists');
  const { deeds, notes } = await whoDid(dir, 'all', days, es, { about: x, max: 500 });
  return { rows: deeds.slice(0, 200).map(({ at, who, what, detail, from, dc }) => ({ at, who, what, detail, from, dc })), notes };
}
