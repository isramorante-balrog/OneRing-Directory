import { useEffect, useState } from 'react';
import { CheckCircle2, Search } from 'lucide-react';
import type { Conn, ConnInfo, Security } from '../../shared/types.ts';
import { portOf } from '../../shared/types.ts';
import { call, explain, L, platform } from '../bridge.ts';
import { act, closeModal, fail, toast } from '../store.ts';
import { Busy, Check, Dialog, Field, Seg } from '../ui/kit.tsx';

const HINT: Record<Security, [string, string]> = {
  ldaps: ['Cifrado desde el inicio, puerto 636. La mejor opción si el servidor tiene certificado.', 'Encrypted from the start, port 636. The best choice if the server has a certificate.'],
  starttls: ['Empieza en el 389 y cambia a TLS antes de enviar la contraseña.', 'Starts on 389 and switches to TLS before sending the password.'],
  sealed: ['Puerto 389 con NTLM firmado y cifrado, sin necesidad de certificado. Solo Active Directory. Usa DOMINIO\\usuario o usuario@dominio.', 'Port 389 with signed and encrypted NTLM, no certificate needed. Active Directory only. Use DOMAIN\\user or user@domain.'],
  plain: ['La contraseña y los datos viajan sin cifrar. Úsalo solo en laboratorios.', 'The password and the data travel unencrypted. Use it only in labs.'],
};
export function ConnDialog({ conn, isNew }: { conn: Conn; isNew: boolean }) {
  const [c, setC] = useState(conn), [hosts, setHosts] = useState(conn.hosts.join(', ')), [pw, setPw] = useState<string | undefined>(isNew ? '' : undefined), [res, setRes] = useState<ConnInfo | string | null>(null), [busy, setBusy] = useState(false), [more, setMore] = useState(false), [seen, setSeen] = useState<string[] | null>(null);
  const up = (p: Partial<Conn>) => { setC(x => ({ ...x, ...p })); setRes(null); };
  useEffect(() => { if (isNew && !conn.domain) void call('conn:localDomain').then(d => { if (d) setC(x => x.domain ? x : { ...x, domain: d }); }, () => {}); }, []);
  const win = c.auth === 'session', hint = win && c.security === 'sealed' ? ['Puerto 389 firmado y cifrado por Windows, sin necesidad de certificado. Solo Active Directory.', 'Port 389 signed and encrypted by Windows, no certificate needed. Active Directory only.'] as const : HINT[c.security];
  const full = (): Conn => ({ ...c, hosts: hosts.split(/[\s,;]+/).filter(Boolean), name: c.name.trim() || c.domain || hosts.split(/[\s,;]+/)[0] || '', password: win ? '' : pw, ...(win ? { username: '' } : {}) });
  const ok = !!(c.domain.trim() || hosts.trim());
  const test = async () => { setBusy(true); setRes(null); try { setRes(await call('conn:test', full())); } catch (e) { setRes(explain(e)); } finally { setBusy(false); } };
  const save = async () => { await call('doc:put', 'conns', full()); closeModal(); call('conn:open', c.id).then(() => toast(L('Conectado', 'Connected')), fail); };
  return <Dialog size="wide" title={isNew ? L('Agregar dominio o directorio', 'Add domain or directory') : c.name} onSubmit={() => { if (ok && !busy) save().catch(fail); }} foot={<><button type="button" disabled={!ok || busy} onClick={() => void test()}>{busy ? <Busy /> : null}{L('Probar conexión', 'Test connection')}</button><i /><button type="button" onClick={closeModal}>{L('Cancelar', 'Cancel')}</button><button className="primary" disabled={!ok || busy}>{L('Guardar y conectar', 'Save and connect')}</button></>}>
    <div className="grid">
      <Field label={L('Dominio DNS', 'DNS domain')} hint={seen ? seen.length ? L(`Controladores: ${seen.join(', ')}`, `Controllers: ${seen.join(', ')}`) : L('El DNS no anuncia controladores para ese dominio. Escribe el servidor.', 'DNS announces no controllers for that domain. Type the server.') : L('Los controladores se buscan solos en el DNS.', 'Controllers are found through DNS.')}><div className="joined"><input value={c.domain} autoFocus placeholder="empresa.local" spellCheck={false} onChange={e => { up({ domain: e.target.value.trim() }); setSeen(null); }} /><button type="button" disabled={!c.domain} aria-label={L('Buscar controladores', 'Find controllers')} onClick={act(async () => setSeen(await call('conn:discover', c.domain)))}><Search size={14} /></button></div></Field>
      <Field label={L('Servidores (opcional)', 'Servers (optional)')} hint={L('Varios separados por coma: si uno falla, sigue el otro.', 'Several separated by commas: if one fails, the next one takes over.')}><input value={hosts} placeholder="dc01.empresa.local" spellCheck={false} onChange={e => { setHosts(e.target.value); setRes(null); }} /></Field>
      <Field label={L('Nombre para mostrar', 'Display name')}><input value={c.name} placeholder={c.domain} onChange={e => up({ name: e.target.value })} /></Field>
      <Field label={L('Entorno', 'Environment')}><Seg label={L('Entorno', 'Environment')} value={c.env} onChange={env => up({ env })} options={[['prod', L('Producción', 'Production')], ['test', L('Pruebas', 'Test')], ['dev', L('Desarrollo', 'Development')]]} /></Field>
    </div>
    <Field label={L('Seguridad', 'Security')} wide hint={L(hint[0], hint[1])} bad={c.security === 'plain'}><Seg label={L('Seguridad', 'Security')} value={c.security} onChange={security => up({ security, port: 0 })} options={[['ldaps', 'LDAPS'], ['starttls', 'StartTLS'], ['sealed', win ? L('Sellado', 'Sealed') : L('NTLM sellado', 'Sealed NTLM')], ...(win ? [] : [['plain', L('Sin cifrar', 'Unencrypted')] as [Security, string]])]} /></Field>
    {(platform === 'win32' || win) && <Field label={L('Entrar con', 'Sign in with')} wide hint={win ? L('Usa Kerberos con la cuenta que abrió Windows, sin guardar contraseñas. Escribe el nombre completo de los servidores, no su dirección IP.', 'Uses Kerberos with the account that opened Windows, storing no passwords. Type the full name of the servers, not their IP address.') : undefined}><Seg label={L('Entrar con', 'Sign in with')} value={win ? 'session' : 'password'} onChange={v => up({ auth: v === 'session' ? 'session' : undefined, ...(v === 'session' && c.security === 'plain' ? { security: 'ldaps' as const, port: 0 } : {}) })} options={[['password', L('Usuario y contraseña', 'User and password')], ['session', L('Mi sesión de Windows', 'My Windows session')]]} /></Field>}
    {!win && <><div className="grid">
      <Field label={L('Usuario', 'User')}><input value={c.username} placeholder={c.security === 'sealed' ? 'EMPRESA\\admin' : L('admin@empresa.local o un DN', 'admin@company.local or a DN')} spellCheck={false} autoComplete="off" onChange={e => up({ username: e.target.value })} /></Field>
      <Field label={L('Contraseña', 'Password')}><input type="password" value={pw ?? ''} placeholder={conn.hasPassword ? '••••••••' : ''} autoComplete="new-password" onChange={e => { setPw(e.target.value); setRes(null); }} /></Field>
    </div>
    <Check label={L('Guardar la contraseña en la bóveda cifrada', 'Save the password in the encrypted vault')} hint={L('Si no, se pide al conectar. Los reportes programados la necesitan.', 'Otherwise it is asked for when connecting. Scheduled reports need it.')} value={c.savePassword} onChange={savePassword => up({ savePassword })} /></>}
    <Check label={L('Solo lectura', 'Read-only')} hint={L('Bloquea cualquier cambio en este directorio desde la app.', 'Blocks every change to this directory from the app.')} value={c.readOnly} onChange={readOnly => up({ readOnly })} />
    {!c.readOnly && <Check label={L('Los cambios necesitan aprobación', 'Changes need approval')} hint={L('Otra persona los revisa y los aplica con su cuenta. Se configura en Ajustes.', 'Another person reviews them and applies them with their account. Set it up in Settings.')} value={!!c.approve} onChange={approve => up({ approve })} />}
    <button type="button" className="link" aria-expanded={more} onClick={() => setMore(!more)}>{L('Opciones avanzadas', 'Advanced options')}</button>
    {more && <div className="grid"><Field label={L('Puerto', 'Port')}><input type="number" min={0} max={65535} value={c.port || ''} placeholder={String(portOf({ ...c, port: 0 }))} onChange={e => up({ port: Number(e.target.value) || 0 })} /></Field><Field label={L('Tamaño de página', 'Page size')} hint={L('Objetos por respuesta. Active Directory acepta 1000.', 'Objects per response. Active Directory accepts 1000.')}><input type="number" min={10} max={5000} value={c.pageSize} onChange={e => up({ pageSize: Number(e.target.value) || 1000 })} /></Field><Field label={L('DN base (opcional)', 'Base DN (optional)')} wide><input className="mono" value={c.baseDn} placeholder="DC=empresa,DC=local" spellCheck={false} onChange={e => up({ baseDn: e.target.value })} /></Field></div>}
    {typeof res === 'string' && <p className="note bad" role="alert">{res}</p>}
    {res && typeof res !== 'string' && <div className="result" role="status"><b className="ok"><CheckCircle2 size={14} />{L('Conexión correcta', 'Connection works')}</b><span>{res.vendor} · {res.host}</span><span>{L('Base', 'Base')}: <code>{res.base}</code></span><span>{L('Cuenta', 'Account')}: {res.whoami}</span></div>}
  </Dialog>;
}
