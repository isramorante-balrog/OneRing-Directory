import { useState } from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2, CircleHelp, Info, Package, ShieldCheck } from 'lucide-react';
import type { Conn, Finding } from '../../shared/types.ts';
import { ago, call, explain, L, num } from '../bridge.ts';
import { act, errorOf, get, open, openReport, set, useStore } from '../store.ts';
import { Busy, Empty, Head } from '../ui/kit.tsx';

const SEV = { critical: [AlertOctagon, 'Crítico', 'Critical'], high: [AlertTriangle, 'Alto', 'High'], medium: [AlertTriangle, 'Medio', 'Medium'], low: [Info, 'Bajo', 'Low'], info: [Info, 'Informativo', 'Info'] } as const;
export function Security() {
  const conns = useStore(s => s.doc!.conns), scope = useStore(s => s.scope), reports = useStore(s => s.reports), list = conns.filter(c => scope.includes(c.id));
  return <div className="page"><Head title={L('Revisión de seguridad', 'Security review')} text={L('Compara cada dominio con las debilidades que más se aprovechan en Active Directory. Solo lee; no cambia nada.', 'Compares each domain with the weaknesses most often abused in Active Directory. It only reads; it changes nothing.')}><button type="button" onClick={() => open({ type: 'pack', ids: reports.filter(r => r.tags.includes('risk')).map(r => r.id), title: L('Revisión de seguridad de AD', 'AD security review') })}><Package size={14} />{L('Descargar evidencia', 'Download evidence')}</button></Head>{list.map(c => <Domain key={c.id} c={c} />)}{!list.length && <Empty title={L('Elige al menos un dominio arriba', 'Choose at least one domain above')} />}</div>;
}
function Domain({ c }: { c: Conn }) {
  const h = useStore(s => s.health[c.id]), st = useStore(s => s.conns[c.id]), [busy, setBusy] = useState(false), [all, setAll] = useState(false);
  const run = act(async () => { setBusy(true); try { const r = await call('health:run', c.id); set({ health: { ...get().health, [c.id]: r } }); } finally { setBusy(false); } });
  const bad = h?.findings.filter(f => !f.ok && !f.error) ?? [], good = h?.findings.filter(f => f.ok) ?? [], unknown = h?.findings.filter(f => f.error) ?? [];
  if (st?.kind === 'ldap') return <article className="domain"><header><h2>{c.name}</h2><small>{L('La revisión es solo para Active Directory.', 'The review is only for Active Directory.')}</small></header></article>;
  return <article className="domain sec"><header><div><h2>{c.name}</h2><small>{h ? L(`Revisado ${ago(h.at)}`, `Reviewed ${ago(h.at)}`) : st?.state === 'error' ? errorOf(c.id) : L('Sin revisar', 'Not reviewed')}</small></div><i className="push" />{h && <div className="score"><b>{h.score}</b><span>{L('de 100', 'of 100')}</span></div>}<button type="button" className={h ? '' : 'primary'} disabled={busy} onClick={run}>{busy ? <Busy size={13} /> : <ShieldCheck size={14} />}{busy ? L('Revisando', 'Reviewing') : h ? L('Revisar otra vez', 'Review again') : L('Revisar ahora', 'Review now')}</button></header>
    {h && <><ul className="findings">{bad.map(f => <Item key={f.id} f={f} conn={c.id} />)}{!bad.length && <li className="allgood"><CheckCircle2 size={16} className="ok" />{L('No se encontraron debilidades en lo que se pudo revisar.', 'No weaknesses were found in what could be reviewed.')}</li>}</ul>
      {unknown.length > 0 && <details><summary><CircleHelp size={14} />{L(`${unknown.length} sin poder revisar`, `${unknown.length} could not be reviewed`)}</summary><ul className="mini">{unknown.map(f => <li key={f.id}><b>{L(f.es, f.en)}</b><span>{explain(new Error(f.error!))}</span></li>)}</ul></details>}
      {good.length > 0 && <details open={all} onToggle={e => setAll(e.currentTarget.open)}><summary><CheckCircle2 size={14} className="ok" />{L(`${good.length} sin problema`, `${good.length} without problems`)}</summary><ul className="mini">{good.map(f => <li key={f.id}><b>{L(f.es, f.en)}</b><span>{L('No se encontró', 'Not found')}</span></li>)}</ul></details>}</>}
  </article>;
}
function Item({ f, conn }: { f: Finding; conn: string }) {
  const [I, es, en] = SEV[f.severity];
  return <li className={`sev-${f.severity}`}><span className="sev"><I size={15} />{L(es, en)}</span><div><b>{L(f.es, f.en)}</b><p>{L(f.whyEs, f.whyEn)}</p><p className="fix">{L(f.fixEs, f.fixEn)}</p>{f.sample.length > 0 && <small>{f.sample.join(', ')}{f.count > f.sample.length ? L(` y ${num(f.count - f.sample.length)} más`, ` and ${num(f.count - f.sample.length)} more`) : ''}</small>}</div>{f.report && <button type="button" onClick={() => openReport(f.report!, undefined, [conn])}>{L(`Ver ${num(f.count)}`, `See ${num(f.count)}`)}</button>}</li>;
}
