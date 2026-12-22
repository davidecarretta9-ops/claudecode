import { inflateRawSync } from 'node:zlib';
import { HttpError } from './http';

// Legge il testo dai documenti. Claude non accetta Word, Excel e PowerPoint, OpenAI sì: estraendo
// qui il testo, tutti e due lavorano sullo stesso contenuto.

const MAX_XML = 60 * 1024 * 1024;

const unreadable = (why: string) => new HttpError(400, why);

// ---------- Archivio ZIP: il contenitore dei formati Office ----------

class Zip {
  private readonly entries = new Map<string, { method: number; size: number; at: number }>();
  /** Spazio rimasto: un file piccolo può nascondere contenuti enormi. */
  private left = MAX_XML;

  constructor(private readonly buf: Buffer) {
    let end = buf.length - 22;
    while (end >= 0 && end > buf.length - 65_600 && buf.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0 || buf.readUInt32LE(end) !== 0x06054b50) throw new RangeError('zip');
    let at = buf.readUInt32LE(end + 16);
    for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
      if (buf.readUInt32LE(at) !== 0x02014b50) throw new RangeError('zip');
      const [name, extra, comment] = [28, 30, 32].map((o) => buf.readUInt16LE(at + o));
      this.entries.set(buf.toString('utf8', at + 46, at + 46 + name), {
        method: buf.readUInt16LE(at + 10),
        size: buf.readUInt32LE(at + 20),
        at: buf.readUInt32LE(at + 42),
      });
      at += 46 + name + extra + comment;
    }
  }

  has = (name: string) => this.entries.has(name);
  names = () => [...this.entries.keys()];

  text(name: string): string {
    const e = this.entries.get(name);
    if (!e) return '';
    const start = e.at + 30 + this.buf.readUInt16LE(e.at + 26) + this.buf.readUInt16LE(e.at + 28);
    const raw = this.buf.subarray(start, start + e.size);
    const data = e.method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, this.left) });
    this.left -= data.length;
    return data.toString('utf8');
  }
}

// ---------- XML ----------

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{1,6}));/gi, (all, dec, hex, name) => {
    if (name) return NAMED[name] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

const attr = (tag: string, name: string) => decode(new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '');

/** Collegamenti interni al documento: identificativo → percorso. */
function links(zip: Zip, file: string): Map<string, { target: string; type: string }> {
  const cut = file.lastIndexOf('/');
  const dir = file.slice(0, cut);
  const map = new Map<string, { target: string; type: string }>();
  for (const [tag] of zip.text(`${dir}/_rels/${file.slice(cut + 1)}.rels`).matchAll(/<Relationship\s[^>]*>/g)) {
    const raw = attr(tag, 'Target');
    const target = raw.startsWith('/') ? raw.slice(1) : new URL(raw, `file:///${dir}/`).pathname.slice(1);
    map.set(attr(tag, 'Id'), { target, type: attr(tag, 'Type') });
  }
  return map;
}

// ---------- Word ----------

function wordText(xml: string): string {
  let out = '';
  // Le caselle di testo compaiono due volte: la seconda copia serve ai programmi vecchi.
  const clean = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');
  for (const [tag, text] of clean.matchAll(
    /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>|<\/w:(?:p|tc|tr)>/g,
  )) {
    if (text !== undefined) out += decode(text);
    else if (tag === '<w:tab/>') out += '\t';
    else if (tag === '</w:tc>') out = `${out.trimEnd()} | `;
    else out += '\n';
  }
  return out;
}

// ---------- PowerPoint ----------

const slideText = (xml: string) =>
  [...xml.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>|<\/a:p>|<a:br(?:\s[^>]*)?\/?>/g)]
    .map(([, text]) => (text === undefined ? '\n' : decode(text)))
    .join('')
    .replace(/\n{2,}/g, '\n')
    .trim();

function slides(zip: Zip): string {
  const deck = 'ppt/presentation.xml';
  const targets = links(zip, deck);
  return [...zip.text(deck).matchAll(/<p:sldId\s[^>]*>/g)]
    .map(([tag], i) => {
      const file = targets.get(attr(tag, 'r:id'))?.target ?? '';
      const notes = [...links(zip, file).values()].find((l) => l.type.endsWith('/notesSlide'));
      const said = notes ? slideText(zip.text(notes.target)) : '';
      // Le note contengono spesso solo il numero della pagina.
      return `# Diapositiva ${i + 1}\n${slideText(zip.text(file))}${/\D{2}/.test(said) ? `\n\nNote: ${said}` : ''}`;
    })
    .join('\n\n');
}

// ---------- Excel ----------

/** Stili che mostrano un numero come data. Excel salva le date come giorni trascorsi. */
function dateStyles(xml: string): Set<number> {
  const custom = new Set<number>();
  for (const [tag] of xml.matchAll(/<numFmt\s[^>]*>/g)) {
    const code = attr(tag, 'formatCode').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
    if (/[dyhs]/i.test(code) && !/general/i.test(code)) custom.add(Number(attr(tag, 'numFmtId')));
  }
  const styles = new Set<number>();
  const cells = /<cellXfs[\s\S]*?<\/cellXfs>/.exec(xml)?.[0] ?? '';
  [...cells.matchAll(/<xf\s[^>]*>/g)].forEach(([tag], i) => {
    const id = Number(attr(tag, 'numFmtId'));
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || custom.has(id)) styles.add(i);
  });
  return styles;
}

function asDate(serial: number, from1904: boolean): string {
  const iso = new Date(Math.round((serial - (from1904 ? 24_107 : 25_569)) * 86_400) * 1000).toISOString();
  if (serial < 1) return iso.slice(11, 19);
  return serial % 1 ? iso.slice(0, 19).replace('T', ' ') : iso.slice(0, 10);
}

const column = (ref: string) => [...ref.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

function sheets(zip: Zip): string {
  const book = 'xl/workbook.xml';
  const xml = zip.text(book);
  const targets = links(zip, book);
  const textIn = (s: string) => [...s.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decode(m[1])).join('');
  const shared = [...zip.text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    textIn(m[1].replace(/<rPh[\s\S]*?<\/rPh>/g, '')),
  );
  const dates = dateStyles(zip.text('xl/styles.xml'));
  const from1904 = /date1904="(1|true)"/.test(xml);

  return [...xml.matchAll(/<sheet\s[^>]*>/g)]
    .map(([tag]) => {
      const rows: string[] = [];
      const file = zip.text(targets.get(attr(tag, 'r:id'))?.target ?? '');
      for (const [, row] of file.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
        let line = '';
        let at = 1;
        for (const [, head, content] of row.matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          if (!content) continue;
          const [type, ref] = [attr(head ?? '', 't'), attr(head ?? '', 'r')];
          const value = decode(/<v(?:\s[^>]*)?>([^<]*)<\/v>/.exec(content)?.[1] ?? '');
          let cell = value;
          if (type === 's') cell = shared[Number(value)] ?? '';
          else if (type === 'inlineStr') cell = textIn(content);
          else if (type === 'b') cell = value === '1' ? 'VERO' : 'FALSO';
          else if (!type || type === 'n') {
            const n = Number(value);
            if (value && n >= 0 && n < 2_958_466 && dates.has(Number(attr(head ?? '', 's')))) cell = asDate(n, from1904);
          }
          if (!cell) continue;
          const col = column(ref) || at;
          // Una cella molto lontana si indica con il suo nome, invece di riempire la riga di vuoti.
          if (col - at > 30) line += `\t${ref}: `;
          else line += '\t'.repeat(Math.max(0, col - at));
          at = col;
          line += cell.replace(/\s*\n\s*/g, ' ');
        }
        if (line) rows.push(line);
      }
      return `# Foglio: ${attr(tag, 'name')}\n${rows.join('\n') || '(vuoto)'}`;
    })
    .join('\n\n');
}

// ---------- LibreOffice ----------

const openDocument = (xml: string) =>
  decode(
    xml
      .slice(xml.indexOf('<office:body'))
      .replace(/\r?\n/g, ' ')
      .replace(/<table:table\s[^>]*?table:name="([^"]*)"[^>]*>/g, '\n# $1\n')
      .replace(/<\/text:(?:p|h)>(?=\s*<\/table:table-cell>)/g, '')
      .replace(/<\/table:table-cell>|<table:table-cell[^>]*\/>|<text:tab\/>/g, '\t')
      .replace(/<\/table:table-row>|<\/text:(?:p|h)>|<text:line-break\/>/g, '\n')
      .replace(/<text:s(?:\s[^>]*)?\/>/g, ' ')
      .replace(/<[^>]*>/g, ''),
  )
    .replace(/[\t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');

// ---------- Ingresso ----------

/** Testo semplice in una delle codifiche comuni, oppure null se il file non è testo. */
function plainText(buf: Buffer): string | null {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  const odd = buf.subarray(0, 100_000).filter((b) => b < 9 || (b > 13 && b < 32 && b !== 27)).length;
  if (odd) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf); // tipica dei CSV salvati da Excel
  }
}

/** Il testo di un documento, oppure 'pdf': quelli i modelli li leggono da soli, figure comprese. */
export function readDocument(buf: Buffer): { text: string } | 'pdf' {
  if (!buf.length) throw unreadable('Il file è vuoto.');
  if (buf.subarray(0, 1024).includes('%PDF-')) {
    if (buf.includes('/Encrypt')) throw unreadable('Il PDF è protetto. Salvane una copia senza password e riprova.');
    return 'pdf';
  }
  if (buf.length > 8 && buf.readUInt32BE(0) === 0xd0cf11e0) {
    throw unreadable('Il file è in un formato vecchio o protetto da password. Salvalo come .docx, .xlsx, .pptx o PDF.');
  }
  if (buf.length > 4 && buf.readUInt32BE(0) === 0x504b0304) {
    let text: string | null = null;
    try {
      const zip = new Zip(buf);
      if (zip.has('word/document.xml')) {
        const notes = wordText(zip.text('word/footnotes.xml')).trim();
        text = wordText(zip.text('word/document.xml')) + (notes ? `\n\nNote a piè di pagina:\n${notes}` : '');
      } else if (zip.has('ppt/presentation.xml')) text = slides(zip);
      else if (zip.has('xl/workbook.xml')) text = sheets(zip);
      else if (zip.has('content.xml') && zip.has('mimetype')) text = openDocument(zip.text('content.xml'));
    } catch {
      throw unreadable('Il documento è danneggiato o troppo grande da aprire. Prova a salvarlo in PDF.');
    }
    if (text === null) throw unreadable('Questo tipo di file non si può leggere. Esportalo in PDF e riprova.');
    text = text.replace(/\n{3,}/g, '\n\n').trim();
    if (!text) throw unreadable('Il documento non contiene testo. Se è fatto di immagini, salvalo in PDF.');
    return { text };
  }
  const text = plainText(buf);
  if (text === null) {
    throw unreadable('Questo tipo di file non si può leggere. Vanno bene PDF, Word, Excel, PowerPoint e file di testo.');
  }
  if (/^\s*\{\\rtf/.test(text)) throw unreadable('I file RTF non si possono leggere. Salvalo come .docx o PDF.');
  if (!text.trim()) throw unreadable('Il file è vuoto.');
  return { text };
}
