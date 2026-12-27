import PDFDocument from 'pdfkit';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { extractText, getDocumentProxy } from 'unpdf';
import { many, one, type Queryable } from '../db/database.ts';
import { StepError } from '../errors.ts';
import { sha256 } from '../secrets.ts';
import { pieces } from './markup.ts';
import { readZipEntry } from './zip.ts';

/** What a workflow carries of a document. The content stays in the database. */
export interface DocumentRef {
  id: string;
  name: string;
  mime: string;
  size: number;
}

const MIME: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.eml': 'message/rfc822',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
export const UPLOAD_TYPES = Object.keys(MIME);
const MAX_TEXT = 5_000_000;

/** Only the last part of the name, without characters that a file system or a header would read in another way. */
export function safeFileName(name: string): string {
  const base = name.split(/[/\\]/).at(-1) ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*;]/g, '_').replace(/^\.+/, '').trim().slice(-120);
  return clean || 'document';
}

/** The kind comes from the name, and the content must agree with it. */
export function checkedMime(name: string, content: Buffer): string | null {
  const mime = MIME[extname(name).toLowerCase()];
  if (!mime) return null;
  if (mime === 'application/pdf') return content.subarray(0, 1024).includes('%PDF-') ? mime : null;
  if (mime.includes('wordprocessingml')) return content.subarray(0, 2).toString('latin1') === 'PK' ? mime : null;
  return content.subarray(0, 8000).includes(0) ? null : mime;
}

export async function storeDocument(
  db: Queryable,
  d: { orgId: string; name: string; mime: string; content: Buffer; origin: 'upload' | 'generated'; runId?: string; stepKey?: string; userId?: string | null; now: Date },
): Promise<DocumentRef> {
  const row = await one<DocumentRef>(
    db,
    `INSERT INTO documents (org_id, name, mime, size, sha256, content, origin, run_id, step_key, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (org_id, step_key) DO UPDATE SET name = EXCLUDED.name, mime = EXCLUDED.mime, size = EXCLUDED.size, sha256 = EXCLUDED.sha256, content = EXCLUDED.content
     RETURNING id, name, mime, size`,
    [d.orgId, d.name, d.mime, d.content.length, sha256(d.content), d.content, d.origin, d.runId ?? null, d.stepKey ?? null, d.userId ?? null, d.now],
  );
  return row!;
}

export async function findDocuments(db: Queryable, orgId: string, ids: string[]): Promise<DocumentRef[]> {
  const valid = ids.filter((id) => /^[0-9a-f-]{36}$/.test(id));
  const rows = await many<DocumentRef>(db, 'SELECT id, name, mime, size FROM documents WHERE org_id = $1 AND id = ANY($2)', [orgId, valid]);
  return ids.map((id) => rows.find((r) => r.id === id)).filter((r) => r !== undefined);
}

/** Reads the ids from what an expression gave: a document, a list of them, or ids. */
export function documentIds(v: unknown): string[] {
  if (typeof v === 'string') return v ? [v] : [];
  if (Array.isArray(v)) return v.flatMap(documentIds);
  if (v && typeof v === 'object' && typeof (v as DocumentRef).id === 'string') return [(v as DocumentRef).id];
  return [];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', auml: 'ä', ouml: 'ö', aring: 'å', Auml: 'Ä', Ouml: 'Ö', Aring: 'Å', euro: '€' };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{1,8});/gi, (whole, e: string) => {
    if (e[0] !== '#') return ENTITIES[e] ?? whole;
    const code = e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

const LINE_ENDS = new Set(['p', 'div', 'tr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

export function htmlToText(html: string): string {
  const out: string[] = [];
  for (const p of pieces(html)) out.push('text' in p ? p.text : p.name === 'br' || (p.closing && LINE_ENDS.has(p.name)) ? '\n' : ' ');
  return decode(out.join(''))
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Only the text runs (w:t) of the document: not codes of fields, deleted text or the tab stops of a paragraph. */
export function wordToText(xml: string): string {
  const out: string[] = [];
  let [inText, inTabStops] = [false, false];
  for (const p of pieces(xml, new Set())) {
    if ('text' in p) {
      if (inText) out.push(p.text);
    } else if (p.name === 'w:t' || p.name === 'm:t') inText = !p.closing && !p.empty;
    else if (p.name === 'w:tabs') inTabStops = !p.closing && !p.empty;
    else if (p.name === 'w:tab' && !p.closing && !inTabStops) out.push('\t');
    else if ((p.name === 'w:br' || p.name === 'w:cr') && !p.closing) out.push('\n');
    else if (p.name === 'w:p' && p.closing) out.push('\n');
  }
  return decode(out.join('')).replace(/\n{3,}/g, '\n\n').trim();
}

function docxToText(content: Buffer): string {
  const xml = readZipEntry(content, 'word/document.xml', 50_000_000)?.toString('utf8');
  if (!xml) throw new StepError('document', 'The Word document cannot be read');
  return wordToText(xml);
}

export interface DocumentText {
  id: string;
  name: string;
  text: string;
  pages: number;
}

export async function documentText(db: Queryable, orgId: string, id: string, maxCharacters = MAX_TEXT): Promise<DocumentText> {
  const row = /^[0-9a-f-]{36}$/.test(id) ? await one<{ name: string; mime: string; content: Buffer }>(db, 'SELECT name, mime, content FROM documents WHERE org_id = $1 AND id = $2', [orgId, id]) : null;
  if (!row) throw new StepError('document_missing', 'The document no longer exists');
  let text: string;
  let pages = 1;
  try {
    if (row.mime === MIME['.pdf']) {
      const pdf = await getDocumentProxy(new Uint8Array(row.content));
      pages = pdf.numPages;
      text = (await extractText(pdf, { mergePages: false })).text.join('\n\n');
      if (!text.trim()) throw new StepError('document_scanned', `${row.name} has no text: it is probably a scanned picture`);
    } else if (row.mime === MIME['.docx']) text = docxToText(row.content);
    else if (row.mime === 'text/html') text = htmlToText(row.content.toString('utf8'));
    else text = row.content.toString('utf8').replace(/^\uFEFF/, '');
  } catch (err) {
    if (err instanceof StepError) throw err;
    throw new StepError('document', `${row.name} cannot be read`);
  }
  return { id, name: row.name, pages, text: text.slice(0, Math.min(maxCharacters, MAX_TEXT)) };
}

const fonts = join(dirname(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/package.json')), 'ttf');

/** A PDF from simple Markdown: headings, lists, tables as lines, bold lines and paragraphs. */
export function markdownToPdf(markdown: string, title: string, now: Date): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', margin: 56, bufferPages: true, info: { Title: title, Producer: 'AI Workflow Toolkit', CreationDate: now } });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.registerFont('text', join(fonts, 'DejaVuSans.ttf'));
    pdf.registerFont('bold', join(fonts, 'DejaVuSans-Bold.ttf'));
    pdf.font('text').fontSize(10.5);
    const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    for (const line of markdown.split(/\r?\n/)) {
      const heading = /^(#{1,4})\s+(.*)$/.exec(line);
      const item = /^(\s*)[-*]\s+(.*)$/.exec(line);
      if (heading) {
        const size = [18, 14, 12, 11][heading[1]!.length - 1]!;
        pdf.moveDown(0.6).font('bold').fontSize(size).text(plain(heading[2]!)).font('text').fontSize(10.5).moveDown(0.3);
      } else if (item) pdf.text(`•  ${plain(item[2]!)}`, { indent: 10 + item[1]!.length * 6, paragraphGap: 2 });
      else if (/^\s*([-*_]\s*){3,}$/.test(line)) pdf.moveDown(0.5);
      else if (line.trim() === '') pdf.moveDown(0.5);
      else if (/^\*\*[^*]+\*\*$/.test(line.trim())) pdf.font('bold').text(plain(line.trim())).font('text');
      else if (/^\s*\|?[\s:|-]+\|?\s*$/.test(line)) continue;
      else pdf.text(plain(line.replace(/^\s*\|\s?|\s?\|\s*$/g, '').replace(/\s*\|\s*/g, '   ')), { paragraphGap: 2 });
    }
    const { count } = pdf.bufferedPageRange();
    for (let i = 0; i < count; i++) {
      pdf.switchToPage(i);
      // Text below the bottom margin would otherwise make a new page.
      pdf.page.margins.bottom = 0;
      pdf.fontSize(8).fillColor('#666').text(`${i + 1} / ${count}`, 56, pdf.page.height - 36, { align: 'center', width: pdf.page.width - 112, lineBreak: false });
    }
    pdf.end();
  });
}

const escapeHtml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** A complete page. All text is escaped, so a document or a model cannot put scripts in it. */
export function markdownToHtml(markdown: string, title: string): string {
  const inline = (s: string) => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>');
  const out: string[] = [];
  let open = false;
  for (const line of markdown.split(/\r?\n/)) {
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (open && !item) out.push('</ul>');
    if (!open && item) out.push('<ul>');
    open = !!item;
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (item) out.push(`<li>${inline(item[1]!)}</li>`);
    else if (heading) out.push(`<h${heading[1]!.length}>${inline(heading[2]!)}</h${heading[1]!.length}>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (open) out.push('</ul>');
  return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>\n<body>\n${out.join('\n')}\n</body></html>\n`;
}

/** CSV that a spreadsheet opens well. Values that a spreadsheet would run as a formula get an apostrophe in front. */
export function toCsv(data: unknown): string {
  const rows = (Array.isArray(data) ? data : [data]).map((r): Record<string, unknown> => (r && typeof r === 'object' && !Array.isArray(r) ? (r as Record<string, unknown>) : { value: r }));
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?[\d.,]+$/.test(s)) s = `'${s}`;
    return /[",;\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return `\uFEFF${[columns, ...rows.map((r) => columns.map((c) => r[c]))].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
