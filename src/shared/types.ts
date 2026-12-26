export type Lang = 'es' | 'en';
export type Security = 'ldaps' | 'starttls' | 'sealed' | 'plain';
export type Env = 'prod' | 'test' | 'dev';

/** A directory that can be managed. */
export interface Conn {
  id: string; name: string; updatedAt: number;
  /** Servers in order of preference. When empty, they are found through DNS with `domain`. */
  hosts: string[]; domain: string; port: number; security: Security;
  /** With the account that opened Windows, instead of a user name and password. */
  auth?: 'session'; username: string; password?: string; hasPassword?: boolean; savePassword: boolean;
  baseDn: string; env: Env; readOnly: boolean; order: number; pageSize: number;
  /** Changes here need the approval of another person. */
  approve?: boolean;
}
/** An organization of Microsoft Entra ID (Microsoft 365), reached with an app registration of its own. */
export interface Tenant {
  id: string; name: string; updatedAt: number; tenant: string; clientId: string;
  /** With the session of a person, or as an application with a secret. */
  mode: 'user' | 'app'; secret?: string; hasSecret?: boolean; refresh?: string; account?: string; signedIn?: boolean;
  env: Env; readOnly: boolean; approve?: boolean;
}
export interface SavedQuery { id: string; name: string; mode: ConsoleMode; text: string; base?: string; scope?: 'base' | 'one' | 'sub'; attrs?: string; updatedAt: number }
export type ConsoleMode = 'ldap' | 'sql' | 'ldif' | 'pwsh';
export interface Template { id: string; name: string; kind: NewKind; ou: string; attrs: Record<string, string>; groups: string[]; updatedAt: number }
export interface CustomReport { id: string; name: string; category: string; filter: string; base?: string; columns: string[]; updatedAt: number }
export type Format = 'csv' | 'xlsx' | 'html' | 'json' | 'pdf';
export interface Schedule {
  id: string; name: string; reports: string[]; conns: string[]; formats: Format[]; folder: string; params: Record<string, number>;
  every: 'day' | 'week' | 'month'; weekday: number; monthday: number; time: string; on: boolean; lastRun?: number; lastError?: string; updatedAt: number;
  /** Who gets it by email, whether the files go inside, and whether to stay quiet when every report is empty. */
  mailTo?: string[]; attach?: boolean; quiet?: boolean;
}
export interface MailSettings {
  how: 'off' | 'smtp' | 'graph'; from: string;
  host: string; port: number; tls: 'tls' | 'starttls' | 'none'; user: string; password?: string; hasPassword?: boolean;
  /** Organization of Microsoft 365 that sends it. */
  tenant: string;
}
export interface Settings {
  lang: Lang; theme: 'dark' | 'light'; checkUpdates: boolean; autoLockMinutes: number;
  /** Ask for a reason or ticket before every change. */
  requireReason: boolean; rowLimit: number; /** Shared folder where requests wait for approval, and the name others will see. */
  approvals: string; myName: string; upnPattern: string; samPattern: string; namePattern: string; passwordLength: number; mail: MailSettings;
}
export const DEFAULT_SETTINGS: Settings = { lang: 'es', theme: 'dark', checkUpdates: true, autoLockMinutes: 0, requireReason: false, rowLimit: 0, approvals: '', myName: '', upnPattern: '%givenName%.%sn%', samPattern: '%givenName:1%%sn%', namePattern: '%givenName% %sn%', passwordLength: 16, mail: { how: 'off', from: '', host: '', port: 0, tls: 'starttls', user: '', tenant: '' } };
export interface Doc {
  conns: Conn[]; queries: SavedQuery[]; templates: Template[]; reports: CustomReport[]; schedules: Schedule[]; favorites: string[];
  trusted: Record<string, { fingerprint: string; addedAt: number }>; history: { at: number; mode: ConsoleMode; text: string }[];
  settings: Settings; settingsAt: number; deleted: Record<string, number>;
  tenants: Tenant[];
  /** Signs the requests and decisions made with this vault. The private half never leaves it. */
  identity?: { pub: string; key?: string };
  /** Other people's keys, by fingerprint, since the first time they were accepted. */
  people: Record<string, { name: string; addedAt: number }>;
  /** Requests decided from here, so that an old one cannot be used twice. */
  decided: Record<string, number>;
}
export interface VaultStatus { state: 'new' | 'locked' | 'open'; mode?: 'password' | 'os'; osAvailable: boolean; path: string }
export interface ConnInfo {
  id: string; state: 'off' | 'connecting' | 'on' | 'error'; error?: string; host?: string; kind?: 'ad' | 'ldap'; base?: string; config?: string; schema?: string;
  vendor?: string; domainLevel?: number; forestLevel?: number; netbios?: string; dns?: string; sid?: string; recycleBin?: boolean; whoami?: string; bases?: string[];
}

export type Cell = string | number | boolean | null | string[];
export type ColType = 'text' | 'date' | 'bool' | 'number' | 'list' | 'dn' | 'dns';
export interface Col { key: string; es: string; en: string; type: ColType }
/** A result kept in the main process. The interface only asks for the rows it is showing. */
export interface SetInfo { id: string; title: string; cols: Col[]; count: number; total: number; running: boolean; error?: string; ms: number; note?: string; conns: string[]; filter?: string; at: number }
export type ObjKind = 'user' | 'group' | 'computer' | 'ou' | 'container' | 'contact' | 'domain' | 'gpo' | 'service' | 'other';
export interface Row { i: number; conn: string; dn: string; kind: ObjKind; off: boolean; cells: Cell[] }
export interface Ref { conn: string; dn: string }
export interface View { sort?: number; desc?: boolean; find?: string; /** Rows left out of a selection of everything. */ skip?: number[] }

export interface AttrView { name: string; values: string[]; raw: string[]; binary: boolean; type: string; single: boolean; readOnly: boolean; desc?: string; /** Values that were left out because there are too many to edit here. */ more?: number }
export interface AceView { who: string; sid: string; allow: boolean; rights: string[]; on: string; inherited: boolean; risky: boolean }
export interface ObjView {
  ref: Ref; kind: ObjKind; name: string; path: string; off: boolean; locked: boolean; protected: boolean; deleted: boolean;
  attrs: AttrView[]; facts: Record<string, Cell>; memberOf: Ref2[]; members: Ref2[]; membersTotal: number; mandatory: string[]; optional: string[];
  cloud?: { synced: boolean; dynamic: boolean; licenses: { id: string; name: string; byGroup: boolean; error?: string }[] };
}
export interface Ref2 { dn: string; name: string; kind: ObjKind; primary?: boolean; nested?: boolean; off?: boolean }
export interface TreeNode { conn: string; dn: string; name: string; kind: ObjKind; leaf: boolean }

export type NewKind = 'user' | 'group' | 'computer' | 'ou' | 'contact';
export type Action =
  | { do: 'enable' } | { do: 'disable' } | { do: 'unlock' } | { do: 'delete'; tree?: boolean } | { do: 'restore'; to?: string }
  | { do: 'move'; to: string } | { do: 'rename'; name: string }
  | { do: 'password'; mode: 'same' | 'random'; password?: string; mustChange: boolean; unlock: boolean }
  | { do: 'mustChange'; on: boolean } | { do: 'neverExpires'; on: boolean } | { do: 'expire'; at: number | null }
  | { do: 'join'; groups: string[] } | { do: 'leave'; groups: string[] } | { do: 'leaveAll' }
  | { do: 'protect'; on: boolean }
  | { do: 'set'; changes: { attr: string; mode: 'replace' | 'add' | 'remove' | 'clear'; values: string[] }[] }
  | { do: 'offboard'; to?: string; note: string; licenses?: boolean }
  /** Only in Microsoft 365. */
  | { do: 'revoke' } | { do: 'license'; add: string[]; remove: string[] }
  | { do: 'delegate'; to: string; what: Delegation[]; on: boolean };
/** What was asked of the planner. It is what travels in a request: whoever approves works the plan out again with fresh values. */
export type PlanCall =
  | { kind: 'action'; a: Action; refs: Ref[] } | { kind: 'create'; list: NewObject[]; title?: string } | { kind: 'edit'; ref: Ref; changes: { attr: string; values: string[]; binary?: boolean }[] }
  | { kind: 'csv'; conn: string; ou: string; of: NewKind | 'update'; rows: string[][]; o: { mustChange: boolean; enabled: boolean; groups: string[] } } | { kind: 'ldif'; conn: string; text: string };
export type ApprovalState = 'pending' | 'running' | 'done' | 'rejected' | 'withdrawn' | 'invalid';
export interface Approval {
  id: string; at: number; by: string; print: string; mine: boolean; /** Seen before with the same key, new, or the same name with another key. */ known: 'yes' | 'new' | 'changed';
  title: string; reason: string; ready: number; prod: boolean; danger: boolean; where: string[]; state: ApprovalState;
  decidedAt?: number; decidedBy?: string; decidedByMe?: boolean; comment?: string; done?: number; error?: number; pending?: number; why?: string;
  sample: { name: string; dn: string; op: string; diff: Diff[] }[];
}
/** Permissions over a folder that can be given to a person or a group. */
export type Delegation = 'passwords' | 'unlock' | 'enable' | 'profile' | 'users' | 'members' | 'groups' | 'computers' | 'laps' | 'gpo';
export interface NewObject { kind: NewKind; conn: string; ou: string; attrs: Record<string, string | string[]>; password?: string; mustChange?: boolean; enabled?: boolean; groups?: string[]; groupType?: number; /** Attributes that were made up from a pattern: when the value is taken, a number is added instead of failing. */ auto?: string[] }

export type StepState = 'ready' | 'skip' | 'done' | 'error' | 'undone';
export interface Diff { attr: string; before: string[]; after: string[] }
export interface Step { i: number; conn: string; dn: string; name: string; kind: ObjKind; op: 'modify' | 'add' | 'delete' | 'move' | 'password' | 'restore'; diff: Diff[]; state: StepState; note?: string; error?: string; ms?: number; canUndo: boolean }
export interface PlanInfo {
  id: string; title: string; action: string; state: 'building' | 'ready' | 'running' | 'paused' | 'done' | 'cancelled'; createdAt: number; startedAt?: number; endedAt?: number;
  total: number; ready: number; skip: number; done: number; error: number; undone: number; danger: boolean; prod: boolean; reason?: string; manifest?: string; hasPasswords: boolean; canUndo: boolean; conns: string[]; note?: string;
  /** Some directory of this plan only accepts approved changes. */
  cloud?: boolean; locked?: boolean; /** It can be sent to another person. */ canAsk?: boolean;
  approval?: { id: string; by: string; print: string; known: Approval['known']; at: number; reason: string; ready: number };
}
export interface RunOpts { batch: number; delay: number; parallel: number; stopAfter: number; reason: string }

export interface AuditRow { n: number; at: number; who: string; conn: string; host: string; op: string; dn: string; diff: Diff[]; ok: boolean; error?: string; reason?: string; plan?: string; prev: string; hash: string }
export interface Finding { id: string; severity: 'critical' | 'high' | 'medium' | 'low' | 'info'; es: string; en: string; whyEs: string; whyEn: string; fixEs: string; fixEn: string; count: number; report?: string; ok: boolean; error?: string; sample: string[] }
export interface Health { conn: string; at: number; score: number; findings: Finding[] }
export interface Overview { conn: string; at: number; counts: Record<string, number> }
export interface ReportInfo { id: string; cat: string; es: string; en: string; descEs: string; descEn: string; ad: boolean; params: Param[]; tags: string[]; custom?: boolean; cloud?: boolean }
export interface Param { key: string; es: string; en: string; value: number }

export interface PsOut { id: string; run: number; kind: 'text' | 'row' | 'error' | 'warning' | 'info' | 'done' | 'exit'; text?: string; row?: Record<string, string>; ms?: number }
export interface PsState { shell: string | null; ad: boolean; version?: string }

export interface UpdateState { status: 'idle' | 'current' | 'available' | 'working'; at?: number; version?: string; notes?: string; manual?: boolean; url?: string; progress?: number; error?: string }
export interface WebAccess { on: boolean; url: string; background: boolean; browsers: { id: string; name: string; addedAt: number; lastUsed: number; connected: boolean }[] }
export type PromptReq =
  | { type: 'trust'; host: string; fingerprint: string; previous?: string; subject: string; issuer: string; until: string; why: string }
  | { type: 'credentials'; name: string; host: string; username: string };
export type PromptRes = { trust: 'once' | 'always' } | { username: string; password: string } | null;

export interface Events {
  doc: [Doc]; approvals: [Approval[]]; locked: []; web: [WebAccess]; update: [UpdateState]; prompt: [string, PromptReq]; conn: [ConnInfo]; set: [SetInfo]; plan: [PlanInfo]; ps: [PsOut]; health: [Health];
}
export interface Rpc {
  'vault:status': () => VaultStatus; 'vault:create': (mode: 'password' | 'os', pw: string) => Doc; 'vault:unlock': (pw: string) => Doc; 'vault:lock': () => void;
  'vault:changePassword': (mode: 'password' | 'os', current: string, next: string) => void;
  'doc:get': () => Doc; 'doc:settings': (s: Partial<Settings>) => Doc; 'doc:favorite': (id: string, on: boolean) => Doc;
  'doc:put': <K extends Lists>(list: K, item: Doc[K][number]) => Doc; 'doc:remove': (list: Lists, id: string) => Doc; 'doc:forget': (host: string) => Doc;
  'conn:test': (c: Conn) => ConnInfo; 'conn:open': (id: string) => ConnInfo; 'conn:close': (id: string) => void; 'conn:states': () => ConnInfo[]; 'conn:discover': (domain: string) => string[]; 'conn:localDomain': () => string;
  'cloud:signIn': (id: string) => ConnInfo; 'cloud:skus': (id: string, fresh?: boolean) => { id: string; part: string; name: string; total: number; used: number; status: string }[]; 'cloud:csv': (conn: string, kind: 'user' | 'group' | 'update', text: string, opts: { mustChange: boolean; enabled: boolean; groups: string[] }) => PlanInfo;
  'tree:children': (conn: string, dn: string | null) => TreeNode[];
  'dir:list': (conn: string, dn: string, deep: boolean) => string; 'dir:get': (ref: Ref) => ObjView; 'dir:find': (text: string, conns: string[], kinds?: ObjKind[], limit?: number) => Row[];
  'mail:test': (to: string) => void;
  'dir:acl': (ref: Ref) => { owner: string; protected: boolean; aces: AceView[] }; 'dir:who': (ref: Ref, days: number) => { rows: { at: number; who: string; what: string; detail: string; from: string; dc: string }[]; notes: string[] }; 'dir:meta': (ref: Ref) => { attr: string; at: number; version: number; where: string }[];
  'dir:secret': (ref: Ref, what: 'laps' | 'bitlocker') => { label: string; value: string }[]; 'dir:nested': (ref: Ref, up: boolean) => string; 'dir:schema': (conn: string) => { name: string; desc: string; type: string; single: boolean }[];
  'set:info': (id: string) => SetInfo | null; 'set:rows': (id: string, from: number, n: number, v: View) => { rows: Row[]; count: number }; 'set:groups': (id: string, col: number, v: View) => { label: string; n: number }[];
  'set:refs': (id: string, v: View, picked?: number[]) => number; 'set:cancel': (id: string) => void; 'set:drop': (id: string) => void; 'set:export': (id: string, f: Format, v: View, picked?: number[]) => string | null;
  'query:ldap': (conns: string[], q: { base: string; scope: 'base' | 'one' | 'sub'; filter: string; attrs: string; limit: number; deleted: boolean }) => string; 'query:check': (mode: 'ldap' | 'sql', text: string) => { ok: boolean; error?: string; at?: number; filter?: string };
  'query:sql': (conns: string[], text: string) => string; 'query:recent': (mode: ConsoleMode, text: string) => Doc;
  'report:list': () => ReportInfo[]; 'report:run': (id: string, conns: string[], params: Record<string, number>) => string; 'report:pack': (ids: string[], conns: string[], formats: Format[], title: string) => string | null; 'report:folder': () => string | null; 'schedule:run': (id: string) => string;
  'health:run': (conn: string) => Health; 'health:last': () => Health[]; 'home:run': (conn: string) => Overview; 'home:last': () => Overview[];
  'plan:action': (a: Action, target: { refs: Ref[] } | { set: string; view: View; picked?: number[] }) => PlanInfo; 'plan:create': (n: NewObject[]) => PlanInfo; 'plan:csv': (conn: string, ou: string, kind: NewKind | 'update', text: string, opts: { mustChange: boolean; enabled: boolean; groups: string[] }) => PlanInfo;
  'plan:ldif': (conn: string, text: string) => PlanInfo; 'plan:edit': (ref: Ref, changes: { attr: string; values: string[]; binary?: boolean }[]) => PlanInfo; 'plan:undo': (id: string) => PlanInfo; 'plan:list': () => PlanInfo[]; 'plan:info': (id: string) => PlanInfo | null;
  'plan:steps': (id: string, from: number, n: number, only?: StepState) => { steps: Step[]; count: number }; 'plan:run': (id: string, o: RunOpts) => void; 'plan:pause': (id: string, on: boolean) => void; 'plan:cancel': (id: string) => void; 'plan:retry': (id: string) => PlanInfo; 'plan:drop': (id: string) => void;
  'plan:export': (id: string, what: 'manifest' | 'passwords' | 'ldif' | 'pwsh') => string | null;
  'plan:ask': (id: string, reason: string) => void; 'approval:list': () => Approval[]; 'approval:review': (id: string) => PlanInfo; 'approval:reject': (id: string, comment: string) => void; 'approval:withdraw': (id: string) => void; 'approval:me': () => { name: string; print: string };
  'audit:list': (from: number, n: number, find: string) => { rows: AuditRow[]; count: number }; 'audit:verify': () => { ok: boolean; checked: number; brokenAt?: number }; 'audit:export': () => string | null;
  'ps:state': () => PsState; 'ps:run': (session: string, conn: string | null, script: string, simulate: boolean) => number; 'ps:stop': (session: string) => void;
  'io:open': (kind: 'csv' | 'ldif' | 'any') => { name: string; text: string } | null; 'io:decode': (name: string, data: Uint8Array) => { name: string; text: string }; 'io:backup': (pw: string) => string | null; 'io:restore': (text: string, pw: string) => Doc; 'app:saveFile': (name: string, data: Uint8Array) => string | null;
  'prompt:answer': (id: string, r: PromptRes) => void; 'app:external': (url: string) => void; 'app:version': () => string; 'app:reveal': (path: string) => void; 'clip:write': (t: string) => void;
  'update:state': () => UpdateState; 'update:check': () => UpdateState; 'update:install': () => void;
  'web:state': () => WebAccess; 'web:open': () => void; 'web:leave': () => void; 'web:background': (on: boolean) => WebAccess; 'web:off': () => WebAccess; 'web:revoke': (id: string) => WebAccess;
}
export type Lists = 'conns' | 'tenants' | 'queries' | 'templates' | 'reports' | 'schedules';
export const uid = (): string => globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16);
export const newConn = (p: Partial<Conn> = {}): Conn => ({ id: uid(), name: '', updatedAt: 0, hosts: [], domain: '', port: 0, security: 'ldaps', username: '', savePassword: true, baseDn: '', env: 'prod', readOnly: false, order: 0, pageSize: 1000, ...p });
export const newTenant = (p: Partial<Tenant> = {}): Tenant => ({ id: uid(), name: '', updatedAt: 0, tenant: '', clientId: '', mode: 'user', env: 'prod', readOnly: true, ...p });
export const portOf = (c: Pick<Conn, 'port' | 'security'>): number => c.port || (c.security === 'ldaps' ? 636 : 389);
