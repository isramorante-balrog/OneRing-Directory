import type { Cell, Col, CustomReport, ObjKind, ReportInfo } from '../../shared/types.ts';
import { column, needs, type Env } from '../columns.ts';
import { deletedControl, type Directory } from '../directory.ts';
import { spanDays } from '../ad/values.ts';
import { byFirst, type ResultSet, type Sets } from '../sets.ts';
import { WinHost } from '../win/index.ts';
import { byId, DEFS, type Def, type P } from './catalog.ts';
import { SPECIAL, specialCols, split } from './special.ts';

export async function envOf(dir: Directory): Promise<Env> {
  let max: number | null = null;
  if (dir.isAd) { const d = await dir.read(dir.info.base!, ['maxPwdAge']), days = spanDays(d?.str('maxPwdAge') ?? ''); max = days ? days * 864e5 : null; }
  return { maxPwdAge: max, now: Date.now() };
}
const plain = (keys: string[]): Col[] => keys.map(k => { const { key, es, en, type } = column(k); return { key, es, en, type }; });
export function customDef(c: CustomReport): Def {
  return { id: c.id, cat: 'mine', es: c.name, en: c.name, des: c.filter, den: c.filter, tags: [], ad: false, params: [], base: c.base || 'domain', filter: () => c.filter, cols: c.columns.length ? c.columns : ['cn', 'kind', 'dn'], need: [] };
}
export const infoOf = (d: Def, custom = false): ReportInfo => ({ id: d.id, cat: custom ? 'mine' : d.cat, es: d.es, en: d.en, descEs: d.des, descEn: d.den, ad: d.ad, params: d.params, tags: d.tags, custom });
export const reportList = (mine: CustomReport[]): ReportInfo[] => [...mine.map(c => infoOf(customDef(c), true)), ...DEFS.filter(d => !d.win || WinHost.available).map(d => infoOf(d))];

/** Runs one report over one or many directories at once and joins the rows. */
export function runReport(sets: Sets, id: string, dirs: Directory[], given: P, es: boolean, mine: CustomReport[], limit = 0): ResultSet {
  const c = mine.find(x => x.id === id), def = c ? customDef(c) : byId.get(id);
  if (!def) throw new Error('This report no longer exists');
  const p: P = Object.fromEntries(def.params.map(x => [x.key, Number.isFinite(given[x.key]) ? Math.max(0, given[x.key]!) : x.value]));
  const cols = def.special ? specialCols(def) : plain(def.cols);
  const suffix = def.params.length ? ` (${def.params.map(x => `${p[x.key]} ${(es ? x.es : x.en).toLowerCase()}`).join(', ')})` : '';
  const set = sets.make((es ? def.es : def.en) + suffix, cols, dirs.map(d => d.conn.id), def.filter(p) || undefined);
  return set.fill(async () => {
    const errors: string[] = [];
    await Promise.all(dirs.map(async dir => {
      try {
        await dir.open();
        if (def.ad && !dir.isAd) { errors.push(`${dir.conn.name}: ${es ? 'este reporte solo existe en Active Directory' : 'this report only exists in Active Directory'}`); return; }
        const env = await envOf(dir);
        const emit = (dn: string, kind: ObjKind, off: boolean, cells: Cell[]) => { if (limit && set.rows.length >= limit) { set.note = 'LIMIT'; set.abort.abort(); return; } set.push({ conn: dir.conn.id, dn, kind, off, cells }); };
        if (def.special) { const [name, arg] = split(def.special); await SPECIAL[name]!.run({ dir, def, p, set, es, env, arg, emit }); set.tell(); return; }
        const defs = def.cols.map(column);
        const base = def.base === 'domain' ? dir.base : def.base === 'config' ? dir.info.config! : def.base === 'schema' ? dir.info.schema! : def.base;
        for await (const page of dir.search({ base, filter: def.filter(p), attrs: [...new Set([...needs(defs), ...def.need])], signal: set.abort.signal, controls: def.deleted ? [deletedControl] : undefined })) {
          for (const o of page) if (!def.keep || def.keep(o, env, p)) emit(o.dn, o.kind, o.disabled, defs.map(d => d.get(o, env)));
          set.tell();
        }
      } catch (e) { set.check(); errors.push(`${dir.conn.name}: ${e instanceof Error ? e.message : String(e)}`); }
    }));
    if (!def.special) set.arrange(byFirst);
    if (errors.length === dirs.length && errors.length) throw new Error(errors.join('\n'));
    // One domain failing does not hide the others, but the gap is always visible.
    if (errors.length) set.note = [set.note, ...errors].filter(Boolean).join('\n');
  });
}
