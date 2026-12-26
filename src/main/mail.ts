import { randomUUID } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';
import type { MailSettings } from '../shared/types.ts';

export interface Attached { name: string; data: Buffer }
export interface Letter { from: string; to: string[]; subject: string; html: string; text: string; files: Attached[] }
export class SmtpError extends Error { constructor(readonly code: number, text: string) { super(`SMTP ${code}: ${text}`); } }

/** Plain addresses only: what goes into a header or a command must not be able to start another one. */
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/;
export function address(a: string): string { const v = a.trim(); if (!ADDRESS.test(v) || v.length > 254) throw new Error(`"${v}" is not a valid email address`); return v; }
export const addresses = (l: string[]): string[] => [...new Map(l.map(x => address(x)).map(x => [x.toLowerCase(), x])).values()];

const TYPES: Record<string, string> = { csv: 'text/csv', html: 'text/html', json: 'application/json', pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip' };
export const typeOf = (name: string): string => TYPES[name.split('.').at(-1)!.toLowerCase()] ?? 'application/octet-stream';
/** Words of a header outside of ASCII (RFC 2047), in pieces of at most 75 characters. */
export function word(t: string): string {
  const s = t.replace(/[\r\n\t]+/g, ' '); if (/^[ -~]*$/.test(s) && s.length < 900 && !s.includes('=?')) return s;
  const out: string[] = []; let cur = ''; for (const c of s) { if (Buffer.byteLength(cur + c) > 45) { out.push(cur); cur = ''; } cur += c; } out.push(cur);
  return out.map(x => `=?UTF-8?B?${Buffer.from(x).toString('base64')}?=`).join('\r\n ');
}
const b64 = (b: Buffer | string): string => Buffer.from(b as string).toString('base64').replace(/(.{76})(?=.)/g, '$1\r\n');
export function mime(l: Letter, now = new Date()): Buffer {
  const mixed = `=_m_${randomUUID()}`, alt = `=_a_${randomUUID()}`, part = (type: string, body: Buffer | string, more = '') => `Content-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\n${more}\r\n${b64(body)}\r\n`;
  const name = (n: string) => n.replace(/[^\w .()-]+/g, '_');
  return Buffer.from([
    `From: OneRing Directory <${l.from}>`, `To: ${l.to.join(',\r\n ')}`, `Subject: ${word(l.subject)}`, `Date: ${now.toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${randomUUID()}@${l.from.split('@')[1]}>`, 'MIME-Version: 1.0', 'Auto-Submitted: auto-generated', `Content-Type: multipart/mixed; boundary="${mixed}"`, '',
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, '', `--${alt}`, part('text/plain; charset=utf-8', l.text) + `--${alt}`, part('text/html; charset=utf-8', l.html) + `--${alt}--`,
    ...l.files.map(f => `--${mixed}\r\n${part(typeOf(f.name), f.data, `Content-Disposition: attachment; filename="${name(f.name)}"\r\n`).trimEnd()}`), `--${mixed}--`, '',
  ].join('\r\n'));
}

type Trust = (cert: tls.PeerCertificate, why: string) => Promise<boolean>;
/** One conversation with a mail server (RFC 5321). */
class Smtp {
  private buf = ''; private lines: string[] = []; private waiting?: { ok: (r: { code: number; lines: string[] }) => void; no: (e: Error) => void }; private broken?: Error; private late?: NodeJS.Timeout;
  can = new Map<string, string>();
  constructor(private sock: net.Socket) { this.listen(); }
  private listen(): void { this.sock.on('data', (d: Buffer) => this.feed(d.toString('latin1'))); this.sock.on('error', e => this.fail(e)); this.sock.on('close', () => this.fail(new Error('The mail server closed the connection'))); }
  private fail(e: Error): void { this.broken ??= e; clearTimeout(this.late); const w = this.waiting; this.waiting = undefined; w?.no(e); }
  private feed(d: string): void {
    this.buf += d; if (this.buf.length > 1 << 20) { this.fail(new Error('The mail server sent something unexpected')); this.sock.destroy(); return; }
    for (let i = this.buf.indexOf('\n'); i >= 0; i = this.buf.indexOf('\n')) {
      const l = this.buf.slice(0, i).replace(/\r$/, ''); this.buf = this.buf.slice(i + 1); this.lines.push(l);
      if (/^\d{3}( |$)/.test(l)) { const lines = this.lines; this.lines = []; const w = this.waiting; this.waiting = undefined; clearTimeout(this.late); w?.ok({ code: Number(l.slice(0, 3)), lines: lines.map(x => x.slice(4)) }); }
    }
  }
  private reply(ms = 60000): Promise<{ code: number; lines: string[] }> {
    return new Promise((ok, no) => { if (this.broken) { no(this.broken); return; } this.waiting = { ok, no }; this.late = setTimeout(() => { this.fail(new Error('The mail server did not answer in time')); this.sock.destroy(); }, ms); });
  }
  async say(line: string | Buffer | null, good: number[], ms?: number): Promise<string[]> {
    const p = this.reply(ms); if (line !== null && !this.broken) this.sock.write(typeof line === 'string' ? `${line}\r\n` : line);
    const r = await p; if (!good.includes(r.code)) throw new SmtpError(r.code, r.lines.join(' ').slice(0, 400)); return r.lines;
  }
  async hello(): Promise<void> { const me = os.hostname().replace(/[^\w.-]/g, '') || 'localhost', l = await this.say(`EHLO ${me}`, [250]); this.can = new Map(l.slice(1).map(x => { const [k, ...v] = x.trim().split(/[ =]/); return [k!.toUpperCase(), v.join(' ').toUpperCase()]; })); }
  async secure(host: string, trust: Trust): Promise<void> {
    // Whatever arrived before the encryption cannot be trusted.
    this.sock.removeAllListeners(); this.buf = ''; this.lines = []; this.sock = await secure(this.sock, host, trust); this.listen();
  }
  end(): void { if (!this.broken) this.sock.write('QUIT\r\n'); this.broken ??= new Error('CANCELLED'); this.sock.end(); setTimeout(() => this.sock.destroy(), 2000).unref(); }
}
async function secure(raw: net.Socket, host: string, trust: Trust): Promise<tls.TLSSocket> {
  const s = tls.connect({ socket: raw, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
  await new Promise<void>((ok, no) => { const late = setTimeout(() => { s.destroy(); no(new Error('The mail server did not answer in time')); }, 20000); s.once('secureConnect', () => { clearTimeout(late); ok(); }); s.once('error', e => { clearTimeout(late); no(e); }); s.once('close', () => { clearTimeout(late); no(new Error('The mail server closed the connection')); }); });
  s.removeAllListeners('error'); s.removeAllListeners('close');
  const cert = s.getPeerCertificate(), why = s.authorized ? tls.checkServerIdentity(host, cert)?.message ?? '' : String(s.authorizationError ?? 'not trusted');
  if (why) { s.on('error', () => {}); if (!await trust(cert, why)) { s.destroy(); throw new Error('CERT_REJECTED'); } s.removeAllListeners('error'); if (s.destroyed) throw new Error('The mail server closed the connection'); }
  return s;
}
export const smtpPort = (m: Pick<MailSettings, 'port' | 'tls'>): number => m.port || (m.tls === 'tls' ? 465 : m.tls === 'starttls' ? 587 : 25);

export async function smtp(m: MailSettings, l: Letter, trust: Trust): Promise<void> {
  const raw = await new Promise<net.Socket>((ok, no) => { const s = net.connect({ host: m.host, port: smtpPort(m) }), late = setTimeout(() => { s.destroy(); no(new Error(`Timed out connecting to ${m.host}`)); }, 15000); s.once('connect', () => { clearTimeout(late); s.removeAllListeners('error'); ok(s); }); s.once('error', e => { clearTimeout(late); no(e); }); });
  let c: Smtp | undefined;
  try {
    c = new Smtp(m.tls === 'tls' ? await secure(raw, m.host, trust) : raw);
    await c.say(null, [220]); await c.hello();
    if (m.tls === 'starttls') { if (!c.can.has('STARTTLS')) throw new Error('The mail server does not offer STARTTLS'); await c.say('STARTTLS', [220]); await c.secure(m.host, trust); await c.hello(); }
    if (m.user) {
      if (m.tls === 'none') throw new Error('A mail password is never sent without encryption');
      const how = c.can.get('AUTH') ?? '', e = (t: string) => Buffer.from(t).toString('base64');
      if (/\bPLAIN\b/.test(how)) await c.say(`AUTH PLAIN ${e(`\0${m.user}\0${m.password ?? ''}`)}`, [235]);
      else if (/\bLOGIN\b/.test(how)) { await c.say('AUTH LOGIN', [334]); await c.say(e(m.user), [334]); await c.say(e(m.password ?? ''), [235]); }
      else throw new Error('The mail server does not accept a user name and password');
    }
    const body = mime(l), max = Number(c.can.get('SIZE') ?? 0); if (max && body.length > max) throw new Error('TOO_LARGE');
    await c.say(`MAIL FROM:<${l.from}>${c.can.has('SIZE') ? ` SIZE=${body.length}` : ''}`, [250]);
    for (const t of l.to) await c.say(`RCPT TO:<${t}>`, [250, 251]);
    await c.say('DATA', [354]);
    // No line of the message starts with a dot, because it is all base64 and headers.
    await c.say(Buffer.concat([body, Buffer.from('\r\n.\r\n')]), [250], 600000);
  } catch (e) { throw e instanceof SmtpError && [552, 554].includes(e.code) && /size|large|big/i.test(e.message) ? new Error('TOO_LARGE') : e; } finally { if (c) c.end(); else raw.destroy(); }
}
/** The same message for Microsoft Graph, which takes up to 4 MB per request, already encoded. */
export function graphLetter(l: Letter): Record<string, unknown> {
  if (l.files.reduce((n, f) => n + Math.ceil(f.data.length / 3) * 4, 0) > 3.6e6) throw new Error('TOO_LARGE');
  return { message: { subject: l.subject, body: { contentType: 'HTML', content: l.html }, toRecipients: l.to.map(a => ({ emailAddress: { address: a } })), attachments: l.files.map(f => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: f.name, contentType: typeOf(f.name), contentBytes: f.data.toString('base64') })) }, saveToSentItems: true };
}

const esc = (t: string): string => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export interface Summary { title: string; rows: number; note?: string }
/** What people read: how much each report found, and what went wrong. */
export function letterBody(o: { es: boolean; name: string; when: string; list: Summary[]; lines: string[] }): { html: string; text: string } {
  const T = (a: string, b: string) => o.es ? a : b, n = (x: number) => x.toLocaleString(o.es ? 'es-MX' : 'en-US');
  const rows = o.list.map(r => `<tr><td style="padding:6px 16px 6px 0;border-bottom:1px solid #ddd">${esc(r.title)}${r.note ? `<br><span style="color:#a15c00;font-size:13px">${esc(r.note).replace(/\n/g, '<br>')}</span>` : ''}</td><td style="padding:6px 0;border-bottom:1px solid #ddd;text-align:right;vertical-align:top">${n(r.rows)}</td></tr>`).join('');
  return {
    html: `<!doctype html><html><body style="font:15px/1.5 'Segoe UI',system-ui,sans-serif;color:#1b1f27;background:#fff;margin:0;padding:24px"><h1 style="font-size:20px;margin:0 0 4px">${esc(o.name)}</h1><p style="margin:0 0 16px;color:#555">${esc(o.when)}</p>${rows ? `<table style="border-collapse:collapse;min-width:360px"><tr><th style="text-align:left;padding:6px 16px 6px 0;border-bottom:2px solid #1b1f27">${T('Reporte', 'Report')}</th><th style="text-align:right;padding:6px 0;border-bottom:2px solid #1b1f27">${T('Filas', 'Rows')}</th></tr>${rows}</table>` : ''}${o.lines.map(l => `<p>${esc(l)}</p>`).join('')}<p style="color:#777;font-size:13px">OneRing Directory</p></body></html>`,
    text: [o.name, o.when, '', ...o.list.map(r => `${r.title}: ${n(r.rows)}${r.note ? `\r\n  ${r.note.replace(/\n/g, '\r\n  ')}` : ''}`), '', ...o.lines, '', 'OneRing Directory'].join('\r\n'),
  };
}
