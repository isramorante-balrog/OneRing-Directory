import type { Entry } from '../ldap/client.ts';
import type { ObjKind } from '../../shared/types.ts';

export const UAC = { disabled: 2, homeRequired: 8, lockout: 16, noPassword: 32, cantChange: 64, reversible: 128, normal: 512, interdomain: 2048, workstation: 4096, server: 8192, neverExpires: 65536, smartcard: 262144, trustedForDelegation: 524288, notDelegated: 1048576, desOnly: 2097152, noPreauth: 4194304, expired: 8388608, trustedToAuth: 16777216, rodc: 67108864 } as const;
const EPOCH = 11644473600000n;
export const NEVER = 9223372036854775807n;

/** Windows time (100 ns since 1601) to milliseconds. Null when it means "never". */
export function fileTime(v: string | undefined): number | null {
  if (!v || !/^-?\d+$/.test(v)) return null;
  const n = BigInt(v);
  if (n <= 0n || n >= NEVER) return null;
  return Number(n / 10000n - EPOCH);
}
export const toFileTime = (ms: number): string => ((BigInt(Math.round(ms)) + EPOCH) * 10000n).toString();
/** 20261225101500.0Z to milliseconds. */
export function genTime(v: string | undefined): number | null {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)?(\d\d)?(?:[.,]\d+)?(Z|[+-]\d{4})?$/.exec(v ?? '');
  if (!m) return null;
  let t = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +(m[5] ?? 0), +(m[6] ?? 0));
  if (m[7] && m[7] !== 'Z') t -= (m[7][0] === '-' ? -1 : 1) * (Number(m[7].slice(1, 3)) * 60 + Number(m[7].slice(3))) * 60000;
  return t;
}
export const toGenTime = (ms: number): string => new Date(ms).toISOString().replace(/[-:T]/g, '').replace(/\.\d+Z/, '.0Z');

export function sidText(b: Buffer, at = 0): string {
  if (b.length < at + 8) return '';
  const n = b[at + 1]!;
  if (b.length < at + 8 + n * 4) return '';
  let s = `S-${b[at]}-${b.readUIntBE(at + 2, 6)}`;
  for (let i = 0; i < n; i++) s += `-${b.readUInt32LE(at + 8 + i * 4)}`;
  return s;
}
export function sidBytes(s: string): Buffer {
  const p = s.split('-').slice(1).map(Number), b = Buffer.alloc(8 + (p.length - 2) * 4);
  b[0] = p[0]!; b[1] = p.length - 2; b.writeUIntBE(p[1]!, 2, 6);
  p.slice(2).forEach((v, i) => b.writeUInt32LE(v, 8 + i * 4));
  return b;
}
export function guidText(b: Buffer, at = 0): string {
  const h = (i: number, n: number) => b.subarray(at + i, at + i + n).toString('hex'), r = (i: number, n: number) => Buffer.from(b.subarray(at + i, at + i + n)).reverse().toString('hex');
  return `${r(0, 4)}-${r(4, 2)}-${r(6, 2)}-${h(8, 2)}-${h(10, 6)}`;
}
export function guidBytes(s: string): Buffer { const p = s.split('-'); return Buffer.concat([Buffer.from(p[0]!, 'hex').reverse(), Buffer.from(p[1]!, 'hex').reverse(), Buffer.from(p[2]!, 'hex').reverse(), Buffer.from(p[3]! + p[4]!, 'hex')]); }

/** Attribute names are not case sensitive, and servers answer with their own spelling. */
export class Obj {
  private m = new Map<string, Buffer[]>();
  constructor(readonly e: Entry) { for (const [k, v] of Object.entries(e.attrs)) this.m.set(k.toLowerCase(), v); }
  get dn(): string { return this.e.dn; }
  raw(a: string): Buffer | undefined { return this.m.get(a.toLowerCase())?.[0]; }
  raws(a: string): Buffer[] { return this.m.get(a.toLowerCase()) ?? []; }
  has(a: string): boolean { return this.m.has(a.toLowerCase()); }
  str(a: string): string { return this.raw(a)?.toString('utf8') ?? ''; }
  list(a: string): string[] { return this.raws(a).map(b => b.toString('utf8')); }
  num(a: string): number { return Number(this.str(a) || 0); }
  time(a: string): number | null { const v = this.str(a); return v.length > 14 && /[Z.]/.test(v) ? genTime(v) : fileTime(v) ?? genTime(v); }
  uac(bit: number): boolean { return (this.num('userAccountControl') & bit) !== 0; }
  sid(): string { const b = this.raw('objectSid'); return b ? sidText(b) : ''; }
  get kind(): ObjKind { return kindOf(this.list('objectClass')); }
  get disabled(): boolean { return this.uac(UAC.disabled) || /^true$/i.test(this.str('nsAccountLock')) || this.has('pwdAccountLockedTime') && /^000001010000/.test(this.str('pwdAccountLockedTime')); }
}
export function kindOf(classes: string[]): ObjKind {
  const c = new Set(classes.map(x => x.toLowerCase())), has = (...x: string[]) => x.some(y => c.has(y));
  if (has('computer')) return 'computer';
  if (has('msds-groupmanagedserviceaccount', 'msds-managedserviceaccount', 'msds-delegatedmanagedserviceaccount')) return 'service';
  if (has('contact')) return 'contact';
  if (has('user', 'inetorgperson', 'posixaccount', 'account')) return 'user';
  if (has('group', 'groupofnames', 'groupofuniquenames', 'posixgroup', 'groupofurls')) return 'group';
  if (has('organizationalunit')) return 'ou';
  if (has('domaindns', 'dcobject', 'domain')) return 'domain';
  if (has('grouppolicycontainer')) return 'gpo';
  if (has('person', 'organizationalperson')) return 'user';
  if (has('container', 'builtindomain', 'organization', 'locality', 'configuration', 'lostandfound', 'msds-quotacontainer', 'msds-passwordsettingscontainer', 'sitescontainer', 'site')) return 'container';
  return 'other';
}

const TIMES = new Set(['lastlogon', 'lastlogontimestamp', 'lastlogoff', 'pwdlastset', 'accountexpires', 'badpasswordtime', 'lockouttime', 'creationtime', 'ms-mcs-admpwdexpirationtime', 'mslaps-passwordexpirationtime', 'msds-userpasswordexpirytimecomputed', 'msds-lastsuccessfulinteractivelogontime', 'msds-lastfailedinteractivelogontime']);
const SPANS = new Set(['maxpwdage', 'minpwdage', 'lockoutduration', 'lockoutobservationwindow', 'forcelogoff', 'msds-maximumpasswordage', 'msds-minimumpasswordage', 'msds-lockoutduration', 'msds-lockoutobservationwindow']);
const SIDS = new Set(['objectsid', 'sidhistory', 'tokengroups', 'securityidentifier', 'msds-allowedtoactonbehalf']);
const GUIDS = new Set(['objectguid', 'schemaidguid', 'ms-ds-consistencyguid', 'invocationid', 'attributesecurityguid', 'msexchmailboxguid', 'msexcharchiveguid', 'parentguid']);
const BIN = new Set(['jpegphoto', 'thumbnailphoto', 'thumbnaillogo', 'photo', 'usercertificate', 'cacertificate', 'usersmimecertificate', 'ntsecuritydescriptor', 'logonhours', 'replpropertymetadata', 'repluptodatevector', 'repsfrom', 'repsto', 'dsasignature', 'msds-generationid', 'dnsrecord', 'msds-keycredentiallink', 'msds-managedpassword', 'msds-groupmsamembership', 'msds-allowedtoactonbehalfofotheridentity', 'supplementalcredentials', 'unicodepwd', 'auditingpolicy', 'mslaps-encryptedpassword', 'userparameters', 'pkiexpirationperiod', 'pkioverlapperiod', 'pkikeyusage', 'msmqdigests', 'msmqsigncertificates', 'omsyntax', 'omobjectclass', 'cacertificatedn', 'replicationsignature']);
export const spanDays = (v: string): number | null => { if (!/^-?\d+$/.test(v)) return null; const n = BigInt(v); return n === 0n || n <= -NEVER ? null : Math.abs(Number(n / 10000n)) / 86400000; };

export const isBinary = (b: Buffer): boolean => { for (const x of b) if (x < 9 || (x > 13 && x < 32)) return true; return Buffer.from(b.toString('utf8')).length !== b.length; };
/** A value as a person would like to read it. */
export function pretty(attr: string, b: Buffer): string {
  const a = attr.toLowerCase().replace(/;.*$/, ''), s = b.toString('utf8');
  if (TIMES.has(a)) { const t = fileTime(s); return t === null ? (/^\d+$/.test(s) ? (s === '0' ? '0' : '∞') : s) : new Date(t).toISOString(); }
  if (SPANS.has(a)) { const d = spanDays(s); if (d === null) return s === '0' ? '0' : '∞'; return d >= 1 ? `${+d.toFixed(2)} d` : `${Math.round(d * 1440)} min`; }
  if (SIDS.has(a) && b.length >= 8) return sidText(b) || b.toString('hex');
  if (GUIDS.has(a) && b.length === 16) return guidText(b);
  if (a === 'useraccountcontrol') return `${s} (${uacFlags(Number(s)).join(', ')})`;
  if (a === 'grouptype') return `${s} (${groupType(Number(s))})`;
  if (/^\d{14}\.\d+Z$/.test(s) || /^\d{14}Z$/.test(s)) { const t = genTime(s); if (t !== null) return new Date(t).toISOString(); }
  if (BIN.has(a) || isBinary(b)) return b.length > 64 ? `${b.subarray(0, 64).toString('hex')}… (${b.length} bytes)` : b.toString('hex');
  return s;
}
export const binaryAttr = (attr: string, b: Buffer[]): boolean => { const a = attr.toLowerCase().replace(/;.*$/, ''); return BIN.has(a) || SIDS.has(a) || GUIDS.has(a) || b.some(isBinary); };
export const uacFlags = (n: number): string[] => {
  const names: Record<string, string> = { disabled: 'ACCOUNTDISABLE', homeRequired: 'HOMEDIR_REQUIRED', lockout: 'LOCKOUT', noPassword: 'PASSWD_NOTREQD', cantChange: 'PASSWD_CANT_CHANGE', reversible: 'ENCRYPTED_TEXT_PWD_ALLOWED', normal: 'NORMAL_ACCOUNT', interdomain: 'INTERDOMAIN_TRUST_ACCOUNT', workstation: 'WORKSTATION_TRUST_ACCOUNT', server: 'SERVER_TRUST_ACCOUNT', neverExpires: 'DONT_EXPIRE_PASSWORD', smartcard: 'SMARTCARD_REQUIRED', trustedForDelegation: 'TRUSTED_FOR_DELEGATION', notDelegated: 'NOT_DELEGATED', desOnly: 'USE_DES_KEY_ONLY', noPreauth: 'DONT_REQ_PREAUTH', expired: 'PASSWORD_EXPIRED', trustedToAuth: 'TRUSTED_TO_AUTH_FOR_DELEGATION', rodc: 'PARTIAL_SECRETS_ACCOUNT' };
  return Object.entries(UAC).filter(([, b]) => (n & b) !== 0).map(([k]) => names[k]!);
};
export const groupType = (n: number): string => `${n & 2 ? 'Global' : n & 4 ? 'Domain local' : n & 8 ? 'Universal' : '?'} · ${n & 0x80000000 ? 'Security' : 'Distribution'}`;

/** A password that satisfies every complexity policy and is easy to dictate: no look-alike characters. */
export function makePassword(length: number, random: (max: number) => number): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!#%+-=?@*'];
  const all = sets.join(''), n = Math.max(12, Math.min(120, length)), out = sets.map(s => s[random(s.length)]!);
  while (out.length < n) out.push(all[random(all.length)]!);
  for (let i = out.length - 1; i > 0; i--) { const j = random(i + 1); [out[i], out[j]] = [out[j]!, out[i]!]; }
  // Starting with a letter avoids trouble when a list of passwords is opened in a spreadsheet.
  const k = out.findIndex(c => /[a-z]/i.test(c)); [out[0], out[k]] = [out[k]!, out[0]!];
  return out.join('');
}
export const encodePassword = (p: string): Buffer => Buffer.from(`"${p}"`, 'utf16le');

/** %givenName:1%%sn% with the attributes of a person. `%name:3%` takes the first letters. */
export function fillPattern(pattern: string, get: (a: string) => string): string {
  return pattern.replace(/%([a-z][a-z0-9-]*)(?::(\d+))?%/gi, (_m, a: string, n?: string) => { const v = get(a); return n ? [...v].slice(0, Number(n)).join('') : v; });
}
/** Turns "José Núñez" into "jose.nunez" for logon names. */
export const plainName = (v: string): string => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.@-]/g, '').replace(/^\.+|\.+$/g, '').toLowerCase();
