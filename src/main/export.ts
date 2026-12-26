import { deflateRawSync } from 'node:zlib';
import type { Cell, Col, Format, Lang } from '../shared/types.ts';
import { show, type Stored } from './sets.ts';

export interface Sheet { title: string; cols: Col[]; rows: Stored[]; connName(id: string): string; lang: Lang; meta: [string, string][]; note?: string }
const pad = (n: number) => String(n).padStart(2, '0');
/** Local time without surprises: 2026-12-25 08:30. */
export const stamp = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export function cellText(c: Cell, type: Col['type'], lang: Lang): string {
  if (c === null) return '';
  if (type === 'date' && typeof c === 'number') return stamp(c);
  if (typeof c === 'boolean') return lang === 'es' ? (c ? 'Sí' : 'No') : c ? 'Yes' : 'No';
  return show(c);
}
const heads = (s: Sheet): string[] => [...s.cols.map(c => c[s.lang]), ...(s.lang === 'es' ? ['Dominio', 'DN'] : ['Domain', 'DN'])];
const lines = (s: Sheet, r: Stored): string[] => [...s.cols.map((c, i) => cellText(r.cells[i] ?? null, c.type, s.lang)), s.connName(r.conn), r.dn];

/** A spreadsheet runs cells that start with these characters as formulas, so they get an apostrophe. */
export const csvCell = (v: string): string => { const x = /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v; return /[",\n\r;]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
export function toCsv(s: Sheet): Buffer { const out = ['\uFEFF' + heads(s).map(csvCell).join(',')]; for (const r of s.rows) out.push(lines(s, r).map(csvCell).join(',')); return Buffer.from(out.join('\r\n') + '\r\n'); }
export function toJson(s: Sheet): Buffer {
  return Buffer.from(JSON.stringify({ report: s.title, ...Object.fromEntries(s.meta), rows: s.rows.map(r => ({ ...Object.fromEntries(s.cols.map((c, i) => { const v = r.cells[i] ?? null; return [c.key, c.type === 'date' && typeof v === 'number' ? new Date(v).toISOString() : v]; })), domain: s.connName(r.conn), dn: r.dn })) }, null, 1));
}
const esc = (t: string): string => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export function toHtml(s: Sheet, max = Infinity): Buffer {
  const rows = s.rows.slice(0, max), T = (a: string, b: string) => s.lang === 'es' ? a : b;
  return Buffer.from(`<!doctype html><html lang="${s.lang}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(s.title)}</title><style>
body{font:12px/1.45 "IBM Plex Sans","Segoe UI",system-ui,sans-serif;color:#1c2230;margin:28px}h1{font-size:20px;margin:0 0 10px}dl{display:grid;grid-template-columns:auto 1fr;gap:3px 14px;margin:0 0 18px;color:#4c566b}dt{color:#7a8397}dd{margin:0;overflow-wrap:break-word}
table{border-collapse:collapse;width:100%;font-size:11px}thead{display:table-header-group}th{text-align:left;border-bottom:2px solid #a97c16;padding:5px 8px 5px 0;vertical-align:bottom}td{border-bottom:1px solid #dfe3ea;padding:4px 8px 4px 0;vertical-align:top;overflow-wrap:break-word}tr{break-inside:avoid}.n{color:#a3372b;margin:0 0 12px}
</style></head><body><h1>${esc(s.title)}</h1><dl>${s.meta.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>${s.note ? `<p class="n">${esc(s.note)}</p>` : ''}${rows.length < s.rows.length ? `<p class="n">${T(`Se muestran las primeras ${rows.length} filas de ${s.rows.length}. Exporta a Excel o CSV para tenerlas todas.`, `Showing the first ${rows.length} rows of ${s.rows.length}. Export to Excel or CSV to get them all.`)}</p>` : ''}<table><thead><tr>${heads(s).slice(0, -1).map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${lines(s, r).slice(0, -1).map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`);
}

/* ---------- Excel ---------- */
const CRC = Uint32Array.from({ length: 256 }, (_x, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(b: Buffer): number { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]!) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
export function zip(files: [string, Buffer][]): Buffer {
  const out: Buffer[] = [], dir: Buffer[] = []; let at = 0;
  const now = new Date(), time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const [name, data] of files) {
    const n = Buffer.from(name), z = deflateRawSync(data, { level: 6 }), h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc32(data), 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    const d = Buffer.alloc(46); d.writeUInt32LE(0x02014b50); d.writeUInt16LE(20, 4); h.copy(d, 6, 4, 30); d.writeUInt32LE(at, 42);
    out.push(h, n, z); dir.push(d, n); at += 30 + n.length + z.length;
  }
  const size = dir.reduce((a, b) => a + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...out, ...dir, end]);
}
const letter = (n: number): string => { let s = ''; for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
// Characters that XML does not allow would make Excel refuse the file.
 
const xml = (t: string): string => esc(t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')).slice(0, 32000);
export function toXlsx(sheets: Sheet[]): Buffer {
  const files: [string, Buffer][] = [], names = new Set<string>();
  const list = sheets.map((s, k) => {
    let name = s.title.replace(/[[\]:*?/\\']/g, ' ').slice(0, 28).trim() || `Hoja ${k + 1}`; for (let i = 2; names.has(name.toLowerCase()); i++) name = `${name.slice(0, 26)} ${i}`; names.add(name.toLowerCase());
    const h = heads(s), parts = [`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"${k ? '' : ' tabSelected="1"'}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${h.map((_x, i) => `<col min="${i + 1}" max="${i + 1}" width="${i === h.length - 1 ? 60 : s.cols[i]?.type === 'date' ? 17 : 24}" customWidth="1"/>`).join('')}</cols><sheetData>`];
    const cell = (c: number, r: number, t: string, st = 0) => t ? `<c r="${letter(c)}${r}" t="inlineStr"${st ? ` s="${st}"` : ''}><is><t xml:space="preserve">${xml(t)}</t></is></c>` : '';
    parts.push(`<row r="1">${h.map((t, i) => cell(i, 1, t, 1)).join('')}</row>`);
    const rows = s.rows.slice(0, 1048575);
    rows.forEach((r, j) => {
      const n = j + 2, txt = lines(s, r);
      parts.push(`<row r="${n}">${txt.map((t, i) => { const v = r.cells[i], ty = s.cols[i]?.type; if (ty === 'date' && typeof v === 'number') return `<c r="${letter(i)}${n}" s="2"><v>${((v - new Date(v).getTimezoneOffset() * 60000) / 864e5 + 25569).toFixed(6)}</v></c>`; if (ty === 'number' && typeof v === 'number') return `<c r="${letter(i)}${n}"><v>${v}</v></c>`; return cell(i, n, t); }).join('')}</row>`);
    });
    parts.push(`</sheetData><autoFilter ref="A1:${letter(h.length - 1)}${rows.length + 1}"/></worksheet>`);
    files.push([`xl/worksheets/sheet${k + 1}.xml`, Buffer.from(parts.join(''))]);
    return name;
  });
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006';
  files.unshift(
    ['[Content_Types].xml', Buffer.from(`${X}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${list.map((_n, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`)],
    ['_rels/.rels', Buffer.from(`${X}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)],
    ['xl/workbook.xml', Buffer.from(`${X}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${list.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`)],
    ['xl/_rels/workbook.xml.rels', Buffer.from(`${X}<Relationships xmlns="${P}/relationships">${list.map((_n, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${list.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`)],
    ['xl/styles.xml', Buffer.from(`${X}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`)],
  );
  return zip(files);
}
export const fileName = (t: string): string => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'report';
export const EXT: Record<Format, string> = { csv: 'csv', xlsx: 'xlsx', html: 'html', json: 'json', pdf: 'pdf' };

/* ---------- reading CSV ---------- */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, ''), first = t.slice(0, t.search(/\r?\n|$/)), sep = [',', ';', '\t', '|'].map(s => [s, first.split(s).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = []; let row: string[] = [], cur = '', q = false;
  const push = () => { row.push(/^'[=+\-@]/.test(cur) ? cur.slice(1) : cur); cur = ''; };
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"' && cur === '') { q = true; }
    else if (c === sep) push();
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; push(); if (row.some(x => x !== '')) rows.push(row); row = []; }
    else cur += c;
  }
  if (q) throw new Error('The CSV file has a quote that is never closed');
  push(); if (row.some(x => x !== '')) rows.push(row);
  return rows;
}
