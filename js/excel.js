/* =========================================================================
   Vintage Cool Ops — Zero-Dependency Excel (.xlsx) & CSV Reader/Writer
   * Pure browser ES module (no external CDN, 100% offline PWA compatible).
   * Reads standard Microsoft Excel .xlsx workbooks (ZIP STORE & DEFLATE via
     native DecompressionStream('deflate-raw')), sharedStrings, inline strings,
     cached formula results, Excel serial dates, and multi-sheet books.
   * Also parses standard RFC-4180 CSV files cleanly.
   * Generates valid multi-sheet .xlsx workbooks (ZIP STORE + CRC32) that open
     natively in Microsoft Excel, Google Sheets, Apple Numbers & LibreOffice.
   ========================================================================= */

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

/* ---------- CRC32 Table (for valid ZIP / .xlsx generation) ---------- */
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function xmlEsc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlUnesc(s) {
  return String(s || '')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function colIndexToLetters(idx) {
  let n = idx + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

/* ---------- Date Normalization (Handles YYYY-MM-DD, DD/MM/YYYY, Excel Serial) ---------- */
export function normalizeExcelDate(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  if (!s) return null;

  // Already YYYY-MM-DD (or YYYY/MM/DD)
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // Excel serial date number (days since 1899-12-30; e.g. 46096 = 2026-03-15)
  if (/^\d{4,5}(\.\d+)?$/.test(s)) {
    const num = Math.floor(Number(s));
    if (num >= 36526 && num <= 73050) {
      const ms = Date.UTC(1899, 11, 30) + num * 86400000;
      const dt = new Date(ms);
      return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY (Ghana / UK standard) or MM/DD/YYYY when second part > 12
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (dmy) {
    let a = Number(dmy[1]);
    let b = Number(dmy[2]);
    let y = Number(dmy[3]);
    if (y < 100) y += 2000;
    let d = a;
    let m = b;
    if (b > 12 && a <= 12) {
      m = a;
      d = b;
    }
    if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // Natural date strings like "15 Mar 2026" or "Mar 15, 2026"
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) {
    const dt = new Date(parsed);
    const y = dt.getFullYear();
    if (y >= 2000 && y <= 2100) {
      return `${y}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    }
  }
  return null;
}

/* ---------- Minimal ZIP Writer (STORE method 0 — 100% Excel Compatible) ---------- */
function buildZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  files.forEach(({ name, content }) => {
    const nameBytes = encoder.encode(name);
    const dataBytes = content instanceof Uint8Array ? content : encoder.encode(content);
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // compression: STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    // Central directory header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    centralParts.push(ch);
    offset += lh.length + dataBytes.length;
  });

  const centralSize = centralParts.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}

/* ---------- Minimal ZIP Reader (Handles STORE=0 and DEFLATE=8) ---------- */
async function inflateRaw(compressedBytes) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const chunks = [];
    const reader = ds.readable.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const len = chunks.reduce((a, c) => a + c.length, 0);
    const out = new Uint8Array(len);
    let p = 0;
    for (const c of chunks) {
      out.set(c, p);
      p += c.length;
    }
    return out;
  }
  throw new Error('This browser does not support Excel (.xlsx) decompression. Please save your sheet as CSV and import.');
}

async function readZipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory signature (0x06054b50) from end
  let eocdPos = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error('File is not a valid Excel (.xlsx) workbook.');

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const entries = new Map();

  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const slice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(name, slice);
    } else if (method === 8) {
      entries.set(name, await inflateRaw(slice));
    }
  }
  return entries;
}

/* ---------- XLSX Workbook Generator ---------- */
function buildSheetXml(rows, colWidths = []) {
  const colsXml = colWidths.length
    ? `<cols>${colWidths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join('')}</cols>`
    : '';

  const rowsXml = rows
    .map((row, rIdx) => {
      const rNum = rIdx + 1;
      const isHeader = rIdx === 0;
      const cells = (row || [])
        .map((val, cIdx) => {
          if (val == null || val === '') return '';
          const ref = `${colIndexToLetters(cIdx)}${rNum}`;
          const styleAttr = isHeader ? ' s="1"' : rIdx === 1 && row.some((x) => String(x || '').includes('EXAMPLE')) ? ' s="2"' : '';
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${xmlEsc(val)}</t></is></c>`;
        })
        .filter(Boolean)
        .join('');
      return `<row r="${rNum}">${cells}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

export function buildXlsxBytes(sheets = []) {
  const files = [];

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('\n  ')}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets
      .map(
        (sh, i) =>
          `<sheet name="${xmlEsc(sh.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
      )
      .join('\n    ')}
  </sheets>
</workbook>`;

  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('\n  ')}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  // Clean styles: 0 = default, 1 = navy bold header, 2 = soft blue-grey italic example row
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><i/><sz val="10"/><color rgb="FF475569"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF114B9F"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  files.push(
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: wbRels },
    { name: 'xl/styles.xml', content: stylesXml }
  );

  sheets.forEach((sh, i) => {
    files.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: buildSheetXml(sh.rows, sh.colWidths || []),
    });
  });

  return buildZip(files);
}

/* ---------- XLSX Workbook Parser ---------- */
function parseSharedStrings(xml) {
  const strings = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    const inner = m[1];
    let text = '';
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm;
    while ((tm = tRe.exec(inner)) !== null) {
      text += xmlUnesc(tm[1]);
    }
    strings.push(text);
  }
  return strings;
}

function parseSheetXml(xml, sharedStrings) {
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowContent = rm[1];
    const rowArr = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    let fallbackCol = 0;
    while ((cm = cellRe.exec(rowContent)) !== null) {
      const attrs = cm[1] || '';
      const body = cm[2] || '';
      const rMatch = attrs.match(/\br="([A-Z]+)\d+"/);
      const colIdx = rMatch ? colLettersToIndex(rMatch[1]) : fallbackCol;
      fallbackCol = colIdx + 1;

      const tMatch = attrs.match(/\bt="([^"]+)"/);
      const type = tMatch ? tMatch[1] : 'n';

      let val = '';
      if (type === 's') {
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        const idx = vMatch ? Number(vMatch[1]) : -1;
        val = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
      } else if (type === 'inlineStr') {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(body)) !== null) val += xmlUnesc(tm[1]);
      } else if (type === 'str') {
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        val = vMatch ? xmlUnesc(vMatch[1]) : '';
      } else if (type === 'b') {
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        val = vMatch && vMatch[1] === '1' ? 'TRUE' : 'FALSE';
      } else {
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        val = vMatch ? xmlUnesc(vMatch[1]) : '';
      }

      rowArr[colIdx] = val;
    }
    // Fill sparse undefined cells with empty string
    for (let i = 0; i < rowArr.length; i++) {
      if (rowArr[i] === undefined) rowArr[i] = '';
    }
    if (rowArr.some((cell) => String(cell).trim() !== '')) {
      rows.push(rowArr);
    }
  }
  return rows;
}

export async function parseXlsxWorkbook(arrayBuffer) {
  const entries = await readZipEntries(arrayBuffer);
  const wbBytes = entries.get('xl/workbook.xml');
  if (!wbBytes) throw new Error('Invalid Excel workbook: missing xl/workbook.xml');
  const wbXml = decoder.decode(wbBytes);

  const relsBytes = entries.get('xl/_rels/workbook.xml.rels');
  const relsXml = relsBytes ? decoder.decode(relsBytes) : '';
  const relMap = new Map();
  const relRe = /<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"[^>]*\/?>/g;
  let rm;
  while ((rm = relRe.exec(relsXml)) !== null) {
    relMap.set(rm[1], rm[2]);
  }
  // Handle reversed attribute order Target before Id
  const relRe2 = /<Relationship\b[^>]*\bTarget="([^"]+)"[^>]*\bId="([^"]+)"[^>]*\/?>/g;
  while ((rm = relRe2.exec(relsXml)) !== null) {
    if (!relMap.has(rm[2])) relMap.set(rm[2], rm[1]);
  }

  const ssBytes = entries.get('xl/sharedStrings.xml');
  const sharedStrings = ssBytes ? parseSharedStrings(decoder.decode(ssBytes)) : [];

  const sheets = [];
  const sheetRe = /<sheet\b([^>]+)\/?>/g;
  let sm;
  let idx = 0;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    idx += 1;
    const attrs = sm[1];
    const nameM = attrs.match(/\bname="([^"]+)"/);
    const ridM = attrs.match(/\br:id="([^"]+)"/);
    const name = nameM ? xmlUnesc(nameM[1]) : `Sheet${idx}`;
    const rid = ridM ? ridM[1] : null;
    let target = (rid && relMap.get(rid)) || `worksheets/sheet${idx}.xml`;
    target = target.replace(/^\/+/, '');
    if (!target.startsWith('xl/')) target = `xl/${target}`;

    const shBytes = entries.get(target);
    if (!shBytes) continue;
    const rows = parseSheetXml(decoder.decode(shBytes), sharedStrings);
    sheets.push({ name, rows });
  }
  return sheets;
}

/* ---------- RFC-4180 CSV Parser ---------- */
export function parseCsvText(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field.trim());
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}

/* ---------- Vintage Cool Official Backdate Excel Template Definition ---------- */
export function buildVintageCoolTemplateSheets(settings = {}) {
  const prodCats = settings?.expenseSegments?.production || [
    'Salary',
    'Power',
    'Rolls',
    'Packing Bags',
    'Membrane',
    'Filter',
    'Anti-Scalant',
    'Repair Factory',
    'Miscellaneous',
  ];
  const salesCats = settings?.expenseSegments?.sales || [
    'Fuel',
    'Car Maintenance',
    'Insurance',
    'Roadworthy',
    'Miscellaneous',
  ];
  const prices = settings?.prices || [7, 7.5, 8];

  return [
    {
      name: 'Instructions',
      colWidths: [24, 78],
      rows: [
        ['Section', 'How to Fill Out This Vintage Cool Backdate Workbook'],
        ['Overview', 'Fill in as many tabs as you have paper records for (Sales, Production, Expenses, Truck Shipments). You can leave any unused tab blank.'],
        ['Row 2 (EXAMPLE)', 'Row 2 in each tab is an example row (marked EXAMPLE in Notes). Keep it or overwrite it — any row with EXAMPLE in Notes is automatically skipped on import.'],
        ['Date Format', 'Use YYYY-MM-DD (e.g. 2026-03-15) or normal Excel date formatting. Both import automatically.'],
        ['Sales Tab', `One row per sale or per daily price/payment summary. Approved prices: GH₵ ${prices.join(', ')}. Payment Type must be: cash, momo, or credit.`],
        ['Credit Sales', 'For Payment Type = credit, always enter Customer Name. New customers are created automatically and marked approved for historical ledger balances.'],
        ['Production Tab', 'Enter total factory bags produced per day (separate from truck loads). Depot Damaged Bags is optional (default 0).'],
        ['Expenses Tab', `Department must be Production or Sales. Production categories: ${prodCats.join(', ')}. Sales categories: ${salesCats.join(', ')}. You may also type any custom expense name.`],
        ['Paid From', 'For Expenses, Paid From can be: cash, momo, or bank (defaults to cash if left blank).'],
        ['Truck Shipments Tab', 'Optional — fill this if you want historical truck load & return records for warehouse stock reconciliation.'],
        ['How to Import', 'Save this Excel file (.xlsx), open VC Ops → Backdate Ledger → Bulk Excel / CSV Import, upload the file, review the preview totals, and click Import.'],
      ],
    },
    {
      name: 'Sales',
      colWidths: [14, 12, 14, 15, 24, 22, 12, 14, 18, 28],
      rows: [
        ['Date', 'Bags Sold', 'Price Per Bag', 'Payment Type', 'Customer Name', 'Seller / Driver', 'Free Bags', 'Damaged Bags', 'Route / Area', 'Notes'],
        ['2026-03-15', 50, 7.5, 'cash', 'Sample Customer Store', 'Sample Driver', 2, 0, 'Ho Central', 'EXAMPLE — delete or leave as EXAMPLE'],
      ],
    },
    {
      name: 'Production',
      colWidths: [14, 16, 20, 34],
      rows: [
        ['Date', 'Bags Produced', 'Depot Damaged Bags', 'Notes'],
        ['2026-03-15', 1000, 5, 'EXAMPLE — morning & afternoon factory output'],
      ],
    },
    {
      name: 'Expenses',
      colWidths: [14, 15, 22, 15, 13, 32],
      rows: [
        ['Date', 'Department', 'Category', 'Amount (GHS)', 'Paid From', 'Notes'],
        ['2026-03-15', 'Production', 'Power', 350, 'momo', 'EXAMPLE — ECG prepaid factory power'],
      ],
    },
    {
      name: 'Truck Shipments',
      colWidths: [14, 20, 14, 18, 13, 18, 20, 28],
      rows: [
        ['Date', 'Driver Name', 'Truck / Plate', 'Route / Area', 'Bags Loaded', 'Good Bags Returned', 'Cash Handed Over (GHS)', 'Notes'],
        ['2026-03-15', 'Sample Driver', 'VR-0000', 'Ho East', 400, 45, 2500, 'EXAMPLE — paper truck dispatch sheet'],
      ],
    },
  ];
}

export function downloadXlsxTemplate(settings = {}, filename = 'Vintage_Cool_Backdate_Template.xlsx') {
  const bytes = buildXlsxBytes(buildVintageCoolTemplateSheets(settings));
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
