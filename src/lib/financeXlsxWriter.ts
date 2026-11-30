import { roundMoney } from './storage';
import {
  formatExportMonthChipLabel,
  resolveExportTargetMonth,
  sanitizeCsvTextCell,
  type FinanceExportCategoryBreakdown,
  type FinanceExportCurrencySummary,
  type FinanceExportFilters,
  type FinanceExportResult,
  type FinanceExportRow,
} from './financeExcelExport';

export const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface ZipInputEntry {
  name: string;
  content: string | Uint8Array;
}

const utf8Encoder = new TextEncoder();

// Lazy-initialized IEEE 802.3 CRC-32 lookup table
let crc32Table: Uint32Array | null = null;

function getCrc32Table(): Uint32Array {
  if (crc32Table) return crc32Table;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  crc32Table = table;
  return table;
}

export function crc32(bytes: Uint8Array): number {
  const table = getCrc32Table();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const year = Math.max(1980, Math.min(2107, safe.getFullYear()));
  const month = safe.getMonth() + 1;
  const day = safe.getDate();
  const hours = safe.getHours();
  const minutes = safe.getMinutes();
  const seconds = Math.floor(safe.getSeconds() / 2);

  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  return { dosTime, dosDate };
}

/**
 * Empaquetador ZIP puro en TypeScript (método STORE = 0, flag UTF-8 0x0800, CRC-32 real
 * sobre bytes UTF-8). Cero dependencias externas.
 */
export function packZipStore(entries: ZipInputEntry[], modDate: Date = new Date()): Uint8Array {
  const { dosTime, dosDate } = encodeDosDateTime(modDate);

  const prepared = entries.map((entry) => {
    const nameBytes = utf8Encoder.encode(entry.name);
    const dataBytes =
      typeof entry.content === 'string'
        ? utf8Encoder.encode(entry.content)
        : entry.content;
    const checksum = crc32(dataBytes);
    return { nameBytes, dataBytes, checksum };
  });

  let localTotalSize = 0;
  let centralTotalSize = 0;
  for (const item of prepared) {
    localTotalSize += 30 + item.nameBytes.length + item.dataBytes.length;
    centralTotalSize += 46 + item.nameBytes.length;
  }

  const totalSize = localTotalSize + centralTotalSize + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  const localOffsets: number[] = [];
  let offset = 0;

  // 1. Local File Headers + File Data
  for (const item of prepared) {
    localOffsets.push(offset);
    view.setUint32(offset, 0x04034b50, true); // Local file header signature
    view.setUint16(offset + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(offset + 6, 0x0800, true); // General purpose bit flag: UTF-8
    view.setUint16(offset + 8, 0, true); // Compression method: STORE (0)
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, item.checksum, true);
    view.setUint32(offset + 18, item.dataBytes.length, true); // Compressed size
    view.setUint32(offset + 22, item.dataBytes.length, true); // Uncompressed size
    view.setUint16(offset + 26, item.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // Extra field length
    offset += 30;

    output.set(item.nameBytes, offset);
    offset += item.nameBytes.length;

    output.set(item.dataBytes, offset);
    offset += item.dataBytes.length;
  }

  const centralDirectoryOffset = offset;

  // 2. Central Directory File Headers
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    view.setUint32(offset, 0x02014b50, true); // Central directory signature
    view.setUint16(offset + 4, 20, true); // Version made by
    view.setUint16(offset + 6, 20, true); // Version needed to extract
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(offset + 10, 0, true); // STORE
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, item.checksum, true);
    view.setUint32(offset + 20, item.dataBytes.length, true);
    view.setUint32(offset + 24, item.dataBytes.length, true);
    view.setUint16(offset + 28, item.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // Extra field length
    view.setUint16(offset + 32, 0, true); // File comment length
    view.setUint16(offset + 34, 0, true); // Disk number start
    view.setUint16(offset + 36, 0, true); // Internal file attributes
    view.setUint32(offset + 38, 0, true); // External file attributes
    view.setUint32(offset + 42, localOffsets[i], true); // Relative offset of local header
    offset += 46;

    output.set(item.nameBytes, offset);
    offset += item.nameBytes.length;
  }

  // 3. End of Central Directory Record (EOCD)
  view.setUint32(offset, 0x06054b50, true); // EOCD signature
  view.setUint16(offset + 4, 0, true); // Number of this disk
  view.setUint16(offset + 6, 0, true); // Disk with start of central directory
  view.setUint16(offset + 8, prepared.length, true);
  view.setUint16(offset + 10, prepared.length, true);
  view.setUint32(offset + 12, centralTotalSize, true);
  view.setUint32(offset + 16, centralDirectoryOffset, true);
  view.setUint16(offset + 20, 0, true); // ZIP comment length

  return output;
}

// eslint-disable-next-line no-control-regex
const INVALID_XML_CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

export function escapeXml(raw: string): string {
  return (raw ?? '')
    .replace(INVALID_XML_CONTROL_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function inlineStrCell(ref: string, styleId: number, rawValue: string, protectFormula = true): string {
  const safeValue = protectFormula ? sanitizeCsvTextCell(rawValue ?? '') : (rawValue ?? '');
  const escaped = escapeXml(safeValue);
  const preserve = /^\s|\s$|\n/.test(safeValue) ? ' xml:space="preserve"' : '';
  return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t${preserve}>${escaped}</t></is></c>`;
}

function emptyStyledCell(ref: string, styleId: number): string {
  return `<c r="${ref}" s="${styleId}"/>`;
}

function numberCell(ref: string, styleId: number, value: number): string {
  const safe = Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : 0;
  return `<c r="${ref}" s="${styleId}"><v>${safe}</v></c>`;
}

function formulaNumberCell(ref: string, styleId: number, formula: string, cachedValue: number): string {
  const safe = Number.isFinite(cachedValue) ? (Object.is(cachedValue, -0) ? 0 : cachedValue) : 0;
  return `<c r="${ref}" s="${styleId}"><f>${escapeXml(formula)}</f><v>${safe}</v></c>`;
}

function colLetter(index1Based: number): string {
  let n = index1Based;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function computeColumnWidths(
  headers: readonly string[],
  rows: string[][],
  bounds: ReadonlyArray<{ min: number; max: number }>
): number[] {
  return headers.map((header, idx) => {
    let maxLen = header.length;
    for (const r of rows) {
      const len = (r[idx] || '').length;
      if (len > maxLen) maxLen = len;
    }
    const { min, max } = bounds[idx] || { min: 12, max: 32 };
    const width = Math.min(max, Math.max(min, maxLen + 4));
    return Math.round(width * 100) / 100;
  });
}

function renderColsXml(widths: number[]): string {
  const cols = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');
  return `<cols>${cols}</cols>`;
}

function formatDateDDMMYYYY(isoDate?: string): string {
  if (isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    const [y, m, d] = isoDate.split('-');
    return `${d}/${m}/${y}`;
  }
  const now = new Date();
  const d = String(now.getDate()).padStart(2, '0');
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const y = now.getFullYear();
  return `${d}/${m}/${y}`;
}

function describeFiltersSubtitle(
  filters: FinanceExportFilters,
  movementsCount: number
): string {
  const exportedLabel = `Exportado el ${formatDateDDMMYYYY(filters.referenceDate)}`;

  let periodLabel = 'Todo';
  if (filters.period === 'current_month') {
    const chip = formatExportMonthChipLabel(filters.activeMonth, filters.referenceDate);
    periodLabel = chip === 'Este mes' ? `Este mes (${resolveExportTargetMonth(filters)})` : chip;
  } else if (filters.period === 'last_3_months') {
    periodLabel = 'Últimos 3 meses';
  } else if (filters.period === 'current_year') {
    periodLabel = 'Este año';
  }

  const kindLabel =
    filters.kind === 'expense'
      ? 'Gastos'
      : filters.kind === 'income'
        ? 'Ingresos'
        : 'Todos';

  const parts = [
    exportedLabel,
    `Periodo: ${periodLabel}`,
    `Tipo: ${kindLabel}`,
  ];
  if (filters.category && filters.category !== 'all') {
    parts.push(`Categoría: ${filters.category}`);
  }
  if (filters.query && filters.query.trim()) {
    parts.push(`Búsqueda: "${filters.query.trim()}"`);
  }
  parts.push(`${movementsCount} ${movementsCount === 1 ? 'movimiento' : 'movimientos'}`);
  return parts.join(' · ');
}

// Named cellXf style IDs (must match buildStylesXml() exact order)
const STYLE = {
  DEFAULT: 0,
  TITLE_BANNER: 1,
  SUBTITLE_BANNER: 2,
  HEADER_PRIMARY_LEFT: 3,
  HEADER_PRIMARY_RIGHT: 4,
  HEADER_PRIMARY_CENTER: 5,
  HEADER_SECONDARY_LEFT: 6,
  HEADER_SECONDARY_RIGHT: 7,
  HEADER_SECONDARY_CENTER: 8,
  DATA_TEXT_EVEN: 9,
  DATA_TEXT_ODD: 10,
  DATA_CENTER_EVEN: 11,
  DATA_CENTER_ODD: 12,
  DATA_NOTES_EVEN: 13,
  DATA_NOTES_ODD: 14,
  DATA_INCOME_EVEN: 15,
  DATA_INCOME_ODD: 16,
  DATA_EXPENSE_EVEN: 17,
  DATA_EXPENSE_ODD: 18,
  DATA_INT_EVEN: 19,
  DATA_INT_ODD: 20,
  SUMMARY_NET_POS_EVEN: 21,
  SUMMARY_NET_POS_ODD: 22,
  SUMMARY_NET_NEG_EVEN: 23,
  SUMMARY_NET_NEG_ODD: 24,
  DATA_PCT_EVEN: 25,
  DATA_PCT_ODD: 26,
  SECTION_LABEL: 27,
  DATA_BOLD_CENTER_EVEN: 28,
  DATA_BOLD_CENTER_ODD: 29,
} as const;

function buildContentTypesXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>'
  );
}

function buildRootRelsXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>'
  );
}

function buildWorkbookXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="15000"/></bookViews>' +
    '<sheets>' +
    '<sheet name="Movimientos" sheetId="1" r:id="rId1"/>' +
    '<sheet name="Resumen" sheetId="2" r:id="rId2"/>' +
    '</sheets>' +
    '<calcPr calcId="191029" fullCalcOnLoad="1"/>' +
    '</workbook>'
  );
}

function buildWorkbookRelsXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>'
  );
}

/**
 * Orden estricto OOXML: numFmts → fonts → fills → borders → cellStyleXfs → cellXfs → cellStyles.
 * Regla obligatoria de Excel: fillId="0" es patternType="none" y fillId="1" es patternType="gray125".
 */
function buildStylesXml(): string {
  const numFmts = [
    '<numFmt numFmtId="164" formatCode="#,##0.00;-#,##0.00;0"/>',
    '<numFmt numFmtId="165" formatCode="#,##0"/>',
    '<numFmt numFmtId="166" formatCode="0.0%"/>',
  ];

  const fonts = [
    // 0: Body default (#0F172A)
    '<font><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>',
    // 1: Title bold 13pt (#1E1B4B)
    '<font><b/><sz val="13"/><color rgb="FF1E1B4B"/><name val="Calibri"/></font>',
    // 2: Subtitle 9.5pt (#475569)
    '<font><sz val="9.5"/><color rgb="FF475569"/><name val="Calibri"/></font>',
    // 3: Table Header bold white (#FFFFFF)
    '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    // 4: Income emerald (#047857)
    '<font><sz val="10"/><color rgb="FF047857"/><name val="Calibri"/></font>',
    // 5: Expense crimson (#BE123C)
    '<font><sz val="10"/><color rgb="FFBE123C"/><name val="Calibri"/></font>',
    // 6: Bold Income / Positive Net (#047857)
    '<font><b/><sz val="10"/><color rgb="FF047857"/><name val="Calibri"/></font>',
    // 7: Bold Expense / Negative Net (#BE123C)
    '<font><b/><sz val="10"/><color rgb="FFBE123C"/><name val="Calibri"/></font>',
    // 8: Bold Indigo dark (#1E1B4B)
    '<font><b/><sz val="10"/><color rgb="FF1E1B4B"/><name val="Calibri"/></font>',
    // 9: Muted notes (#475569)
    '<font><sz val="10"/><color rgb="FF475569"/><name val="Calibri"/></font>',
  ];

  const fills = [
    // 0: MANDATORY none
    '<fill><patternFill patternType="none"/></fill>',
    // 1: MANDATORY gray125
    '<fill><patternFill patternType="gray125"/></fill>',
    // 2: Celestian title subtle tint (#EEF2FF)
    '<fill><patternFill patternType="solid"><fgColor rgb="FFEEF2FF"/><bgColor indexed="64"/></patternFill></fill>',
    // 3: Celestian Indigo primary header (#4F46E5)
    '<fill><patternFill patternType="solid"><fgColor rgb="FF4F46E5"/><bgColor indexed="64"/></patternFill></fill>',
    // 4: Zebra odd row (#F8FAFC)
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>',
    // 5: Zebra even row (#FFFFFF)
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill>',
    // 6: Deep Indigo secondary header (#312E81)
    '<fill><patternFill patternType="solid"><fgColor rgb="FF312E81"/><bgColor indexed="64"/></patternFill></fill>',
    // 7: Subtitle subtle slate (#F1F5F9)
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>',
  ];

  const borders = [
    // 0: None
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    // 1: Thin slate grid (#E2E8F0)
    '<border>' +
      '<left style="thin"><color rgb="FFE2E8F0"/></left>' +
      '<right style="thin"><color rgb="FFE2E8F0"/></right>' +
      '<top style="thin"><color rgb="FFE2E8F0"/></top>' +
      '<bottom style="thin"><color rgb="FFE2E8F0"/></bottom>' +
      '<diagonal/>' +
      '</border>',
    // 2: Title bottom accent (#C7D2FE)
    '<border>' +
      '<left/><right/><top/>' +
      '<bottom style="thin"><color rgb="FFC7D2FE"/></bottom>' +
      '<diagonal/>' +
      '</border>',
    // 3: Header subtle border (#3730A3)
    '<border>' +
      '<left style="thin"><color rgb="FF3730A3"/></left>' +
      '<right style="thin"><color rgb="FF3730A3"/></right>' +
      '<top style="thin"><color rgb="FF3730A3"/></top>' +
      '<bottom style="thin"><color rgb="FF3730A3"/></bottom>' +
      '<diagonal/>' +
      '</border>',
  ];

  const xf = (
    numFmtId: number,
    fontId: number,
    fillId: number,
    borderId: number,
    horizontal?: 'left' | 'center' | 'right'
  ) => {
    const applyNum = numFmtId > 0 ? ' applyNumberFormat="1"' : '';
    const alignXml = horizontal
      ? `<alignment horizontal="${horizontal}" vertical="center"/>`
      : '<alignment vertical="center"/>';
    return `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${applyNum} applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${alignXml}</xf>`;
  };

  const cellXfs = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>', // 0 DEFAULT
    xf(0, 1, 2, 2, 'left'), // 1 TITLE_BANNER
    xf(0, 2, 7, 0, 'left'), // 2 SUBTITLE_BANNER
    xf(0, 3, 3, 3, 'left'), // 3 HEADER_PRIMARY_LEFT
    xf(0, 3, 3, 3, 'right'), // 4 HEADER_PRIMARY_RIGHT
    xf(0, 3, 3, 3, 'center'), // 5 HEADER_PRIMARY_CENTER
    xf(0, 3, 6, 3, 'left'), // 6 HEADER_SECONDARY_LEFT
    xf(0, 3, 6, 3, 'right'), // 7 HEADER_SECONDARY_RIGHT
    xf(0, 3, 6, 3, 'center'), // 8 HEADER_SECONDARY_CENTER
    xf(0, 0, 5, 1, 'left'), // 9 DATA_TEXT_EVEN
    xf(0, 0, 4, 1, 'left'), // 10 DATA_TEXT_ODD
    xf(0, 0, 5, 1, 'center'), // 11 DATA_CENTER_EVEN
    xf(0, 0, 4, 1, 'center'), // 12 DATA_CENTER_ODD
    xf(0, 9, 5, 1, 'left'), // 13 DATA_NOTES_EVEN
    xf(0, 9, 4, 1, 'left'), // 14 DATA_NOTES_ODD
    xf(164, 4, 5, 1, 'right'), // 15 DATA_INCOME_EVEN
    xf(164, 4, 4, 1, 'right'), // 16 DATA_INCOME_ODD
    xf(164, 5, 5, 1, 'right'), // 17 DATA_EXPENSE_EVEN
    xf(164, 5, 4, 1, 'right'), // 18 DATA_EXPENSE_ODD
    xf(165, 0, 5, 1, 'right'), // 19 DATA_INT_EVEN
    xf(165, 0, 4, 1, 'right'), // 20 DATA_INT_ODD
    xf(164, 6, 5, 1, 'right'), // 21 SUMMARY_NET_POS_EVEN
    xf(164, 6, 4, 1, 'right'), // 22 SUMMARY_NET_POS_ODD
    xf(164, 7, 5, 1, 'right'), // 23 SUMMARY_NET_NEG_EVEN
    xf(164, 7, 4, 1, 'right'), // 24 SUMMARY_NET_NEG_ODD
    xf(166, 0, 5, 1, 'right'), // 25 DATA_PCT_EVEN
    xf(166, 0, 4, 1, 'right'), // 26 DATA_PCT_ODD
    xf(0, 8, 0, 0, 'left'), // 27 SECTION_LABEL
    xf(0, 8, 5, 1, 'center'), // 28 DATA_BOLD_CENTER_EVEN
    xf(0, 8, 4, 1, 'center'), // 29 DATA_BOLD_CENTER_ODD
  ];

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<numFmts count="${numFmts.length}">${numFmts.join('')}</numFmts>` +
    `<fonts count="${fonts.length}">${fonts.join('')}</fonts>` +
    `<fills count="${fills.length}">${fills.join('')}</fills>` +
    `<borders count="${borders.length}">${borders.join('')}</borders>` +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${cellXfs.length}">${cellXfs.join('')}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>'
  );
}

function buildMergedBannerRow(
  rowIndex: number,
  colCount: number,
  height: number,
  styleId: number,
  text: string
): string {
  const cells: string[] = [inlineStrCell(`A${rowIndex}`, styleId, text, false)];
  for (let c = 2; c <= colCount; c++) {
    cells.push(emptyStyledCell(`${colLetter(c)}${rowIndex}`, styleId));
  }
  return `<row r="${rowIndex}" ht="${height}" customHeight="1">${cells.join('')}</row>`;
}

function buildMovimientosSheetXml(
  rows: FinanceExportRow[],
  subtitle: string
): string {
  const headers = [
    'Fecha',
    'Tipo',
    'Categoría',
    'Descripción',
    'Cuenta',
    'Moneda',
    'Monto',
    'Notas',
  ] as const;

  const sampleTextRows = rows.map((r) => [
    r.date,
    r.typeLabel,
    r.category,
    r.description,
    r.account,
    r.currency,
    roundMoney(r.signedAmount).toFixed(2),
    r.notes,
  ]);

  const colWidths = computeColumnWidths(headers, sampleTextRows, [
    { min: 13, max: 16 }, // Fecha
    { min: 11, max: 14 }, // Tipo
    { min: 16, max: 30 }, // Categoría
    { min: 24, max: 48 }, // Descripción
    { min: 16, max: 30 }, // Cuenta
    { min: 10, max: 13 }, // Moneda
    { min: 16, max: 22 }, // Monto
    { min: 14, max: 36 }, // Notas
  ]);

  const sheetRows: string[] = [];

  // Row 1: Title banner A1:H1
  sheetRows.push(
    buildMergedBannerRow(1, 8, 28, STYLE.TITLE_BANNER, 'Celestian LifeOS · Movimientos financieros')
  );
  // Row 2: Subtitle A2:H2
  sheetRows.push(buildMergedBannerRow(2, 8, 20, STYLE.SUBTITLE_BANNER, subtitle));
  // Row 3: Compact spacer
  sheetRows.push('<row r="3" ht="8" customHeight="1"/>');

  // Row 4: Table headers
  const headerStyles = [
    STYLE.HEADER_PRIMARY_CENTER, // Fecha
    STYLE.HEADER_PRIMARY_CENTER, // Tipo
    STYLE.HEADER_PRIMARY_LEFT, // Categoría
    STYLE.HEADER_PRIMARY_LEFT, // Descripción
    STYLE.HEADER_PRIMARY_LEFT, // Cuenta
    STYLE.HEADER_PRIMARY_CENTER, // Moneda
    STYLE.HEADER_PRIMARY_RIGHT, // Monto
    STYLE.HEADER_PRIMARY_LEFT, // Notas
  ];
  const headerCells = headers
    .map((label, i) => inlineStrCell(`${colLetter(i + 1)}4`, headerStyles[i], label, false))
    .join('');
  sheetRows.push(`<row r="4" ht="26" customHeight="1">${headerCells}</row>`);

  // Rows 5..N: Data rows with zebra striping
  rows.forEach((row, index) => {
    const r = index + 5;
    const isOdd = index % 2 === 1;
    const textStyle = isOdd ? STYLE.DATA_TEXT_ODD : STYLE.DATA_TEXT_EVEN;
    const centerStyle = isOdd ? STYLE.DATA_CENTER_ODD : STYLE.DATA_CENTER_EVEN;
    const notesStyle = isOdd ? STYLE.DATA_NOTES_ODD : STYLE.DATA_NOTES_EVEN;
    const amountStyle =
      row.signedAmount >= 0
        ? isOdd
          ? STYLE.DATA_INCOME_ODD
          : STYLE.DATA_INCOME_EVEN
        : isOdd
          ? STYLE.DATA_EXPENSE_ODD
          : STYLE.DATA_EXPENSE_EVEN;

    const cells = [
      inlineStrCell(`A${r}`, centerStyle, row.date, true),
      inlineStrCell(`B${r}`, centerStyle, row.typeLabel, true),
      inlineStrCell(`C${r}`, textStyle, row.category, true),
      inlineStrCell(`D${r}`, textStyle, row.description, true),
      inlineStrCell(`E${r}`, textStyle, row.account, true),
      inlineStrCell(`F${r}`, centerStyle, row.currency, true),
      numberCell(`G${r}`, amountStyle, roundMoney(row.signedAmount)),
      inlineStrCell(`H${r}`, notesStyle, row.notes, true),
    ].join('');

    sheetRows.push(`<row r="${r}" ht="21" customHeight="1">${cells}</row>`);
  });

  const lastRow = Math.max(4, 4 + rows.length);
  const dimensionRef = `A1:H${lastRow}`;
  const autoFilterRef = `A4:H${lastRow}`;

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="${dimensionRef}"/>` +
    '<sheetViews>' +
    '<sheetView tabSelected="1" workbookViewId="0">' +
    '<pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/>' +
    '<selection pane="bottomLeft" activeCell="A5" sqref="A5"/>' +
    '</sheetView>' +
    '</sheetViews>' +
    '<sheetFormatPr defaultRowHeight="21"/>' +
    renderColsXml(colWidths) +
    `<sheetData>${sheetRows.join('')}</sheetData>` +
    `<autoFilter ref="${autoFilterRef}"/>` +
    '<mergeCells count="2">' +
    '<mergeCell ref="A1:H1"/>' +
    '<mergeCell ref="A2:H2"/>' +
    '</mergeCells>' +
    '</worksheet>'
  );
}

function buildResumenSheetXml(
  rowsCount: number,
  summariesByCurrency: FinanceExportCurrencySummary[],
  categoryBreakdown: FinanceExportCategoryBreakdown[],
  subtitle: string
): string {
  const movLastRow = Math.max(5, 4 + rowsCount);
  const sheetRows: string[] = [];

  // Row 1: Title banner A1:F1
  sheetRows.push(
    buildMergedBannerRow(1, 6, 28, STYLE.TITLE_BANNER, 'Celestian LifeOS · Resumen financiero')
  );
  // Row 2: Subtitle A2:F2
  sheetRows.push(buildMergedBannerRow(2, 6, 20, STYLE.SUBTITLE_BANNER, subtitle));
  // Row 3: Compact spacer
  sheetRows.push('<row r="3" ht="8" customHeight="1"/>');

  // Tabla A: Resumen por moneda
  sheetRows.push(
    `<row r="4" ht="22" customHeight="1">${inlineStrCell('A4', STYLE.SECTION_LABEL, 'Resumen por moneda', false)}</row>`
  );

  const tableAHeaders = [
    { label: 'Moneda', style: STYLE.HEADER_PRIMARY_CENTER },
    { label: 'Movimientos', style: STYLE.HEADER_PRIMARY_RIGHT },
    { label: 'Total ingresos', style: STYLE.HEADER_PRIMARY_RIGHT },
    { label: 'Total gastos', style: STYLE.HEADER_PRIMARY_RIGHT },
    { label: 'Balance neto', style: STYLE.HEADER_PRIMARY_RIGHT },
  ];
  sheetRows.push(
    `<row r="5" ht="26" customHeight="1">${tableAHeaders
      .map((h, i) => inlineStrCell(`${colLetter(i + 1)}5`, h.style, h.label, false))
      .join('')}</row>`
  );

  const currencySummaryRowMap = new Map<string, number>();

  summariesByCurrency.forEach((summary, index) => {
    const r = 6 + index;
    currencySummaryRowMap.set(summary.currency, r);
    const isOdd = index % 2 === 1;

    const currencyStyle = isOdd ? STYLE.DATA_BOLD_CENTER_ODD : STYLE.DATA_BOLD_CENTER_EVEN;
    const intStyle = isOdd ? STYLE.DATA_INT_ODD : STYLE.DATA_INT_EVEN;
    const incomeStyle = isOdd ? STYLE.DATA_INCOME_ODD : STYLE.DATA_INCOME_EVEN;
    const expenseStyle = isOdd ? STYLE.DATA_EXPENSE_ODD : STYLE.DATA_EXPENSE_EVEN;
    const netStyle =
      summary.netBalance >= 0
        ? isOdd
          ? STYLE.SUMMARY_NET_POS_ODD
          : STYLE.SUMMARY_NET_POS_EVEN
        : isOdd
          ? STYLE.SUMMARY_NET_NEG_ODD
          : STYLE.SUMMARY_NET_NEG_EVEN;

    const signedExpenses = roundMoney(summary.totalExpense > 0 ? -summary.totalExpense : 0);
    const totalIncome = roundMoney(summary.totalIncome);
    const netBalance = roundMoney(summary.netBalance);

    const countFormula = `COUNTIF(Movimientos!$F$5:$F$${movLastRow},A${r})`;
    const incomeFormula = `SUMIFS(Movimientos!$G$5:$G$${movLastRow},Movimientos!$F$5:$F$${movLastRow},A${r},Movimientos!$G$5:$G$${movLastRow},">0")`;
    const expenseFormula = `SUMIFS(Movimientos!$G$5:$G$${movLastRow},Movimientos!$F$5:$F$${movLastRow},A${r},Movimientos!$G$5:$G$${movLastRow},"<0")`;
    const netFormula = `C${r}+D${r}`;

    const cells = [
      inlineStrCell(`A${r}`, currencyStyle, summary.currency, true),
      formulaNumberCell(`B${r}`, intStyle, countFormula, summary.count),
      formulaNumberCell(`C${r}`, incomeStyle, incomeFormula, totalIncome),
      formulaNumberCell(`D${r}`, expenseStyle, expenseFormula, signedExpenses),
      formulaNumberCell(`E${r}`, netStyle, netFormula, netBalance),
    ].join('');

    sheetRows.push(`<row r="${r}" ht="21" customHeight="1">${cells}</row>`);
  });

  // Tabla B: Desglose por categoría (separado por moneda)
  const tableASize = summariesByCurrency.length;
  const spacerRowIndex = 6 + tableASize;
  sheetRows.push(`<row r="${spacerRowIndex}" ht="12" customHeight="1"/>`);

  const sectionBRow = spacerRowIndex + 1;
  sheetRows.push(
    `<row r="${sectionBRow}" ht="22" customHeight="1">${inlineStrCell(
      `A${sectionBRow}`,
      STYLE.SECTION_LABEL,
      'Desglose por categoría (separado por moneda)',
      false
    )}</row>`
  );

  const headerBRow = sectionBRow + 1;
  const tableBHeaders = [
    { label: 'Moneda', style: STYLE.HEADER_SECONDARY_CENTER },
    { label: 'Categoría', style: STYLE.HEADER_SECONDARY_LEFT },
    { label: 'Tipo', style: STYLE.HEADER_SECONDARY_CENTER },
    { label: 'Movimientos', style: STYLE.HEADER_SECONDARY_RIGHT },
    { label: 'Total', style: STYLE.HEADER_SECONDARY_RIGHT },
    { label: '% del tipo', style: STYLE.HEADER_SECONDARY_RIGHT },
  ];
  sheetRows.push(
    `<row r="${headerBRow}" ht="26" customHeight="1">${tableBHeaders
      .map((h, i) => inlineStrCell(`${colLetter(i + 1)}${headerBRow}`, h.style, h.label, false))
      .join('')}</row>`
  );

  categoryBreakdown.forEach((item, index) => {
    const r = headerBRow + 1 + index;
    const isOdd = index % 2 === 1;
    const centerStyle = isOdd ? STYLE.DATA_CENTER_ODD : STYLE.DATA_CENTER_EVEN;
    const textStyle = isOdd ? STYLE.DATA_TEXT_ODD : STYLE.DATA_TEXT_EVEN;
    const intStyle = isOdd ? STYLE.DATA_INT_ODD : STYLE.DATA_INT_EVEN;
    const pctStyle = isOdd ? STYLE.DATA_PCT_ODD : STYLE.DATA_PCT_EVEN;
    const isIncome = item.typeLabel === 'Ingreso';
    const amountStyle = isIncome
      ? isOdd
        ? STYLE.DATA_INCOME_ODD
        : STYLE.DATA_INCOME_EVEN
      : isOdd
        ? STYLE.DATA_EXPENSE_ODD
        : STYLE.DATA_EXPENSE_EVEN;

    const signedTotal = roundMoney(item.signedTotal);
    const countFormula = `COUNTIFS(Movimientos!$F$5:$F$${movLastRow},A${r},Movimientos!$C$5:$C$${movLastRow},B${r},Movimientos!$B$5:$B$${movLastRow},C${r})`;
    const totalFormula = `SUMIFS(Movimientos!$G$5:$G$${movLastRow},Movimientos!$F$5:$F$${movLastRow},A${r},Movimientos!$C$5:$C$${movLastRow},B${r},Movimientos!$B$5:$B$${movLastRow},C${r})`;

    const summaryRow = currencySummaryRowMap.get(item.currency);
    const denomRef = summaryRow ? `${isIncome ? 'C' : 'D'}${summaryRow}` : null;
    const pctFormula = denomRef ? `IF(${denomRef}=0,0,E${r}/${denomRef})` : '0';

    const cells = [
      inlineStrCell(`A${r}`, centerStyle, item.currency, true),
      inlineStrCell(`B${r}`, textStyle, item.category, true),
      inlineStrCell(`C${r}`, centerStyle, item.typeLabel, true),
      formulaNumberCell(`D${r}`, intStyle, countFormula, item.count),
      formulaNumberCell(`E${r}`, amountStyle, totalFormula, signedTotal),
      formulaNumberCell(`F${r}`, pctStyle, pctFormula, item.share),
    ].join('');

    sheetRows.push(`<row r="${r}" ht="21" customHeight="1">${cells}</row>`);
  });

  const lastRow = headerBRow + categoryBreakdown.length;
  const dimensionRef = `A1:F${lastRow}`;

  const sampleRows: string[][] = [
    ...summariesByCurrency.map((s) => [
      s.currency,
      String(s.count),
      roundMoney(s.totalIncome).toFixed(2),
      roundMoney(s.totalExpense).toFixed(2),
      roundMoney(s.netBalance).toFixed(2),
      '',
    ]),
    ...categoryBreakdown.map((c) => [
      c.currency,
      c.category,
      c.typeLabel,
      String(c.count),
      roundMoney(c.signedTotal).toFixed(2),
      '100.0%',
    ]),
  ];

  const colWidths = computeColumnWidths(
    ['Moneda', 'Categoría / Movimientos', 'Total ingresos / Tipo', 'Total gastos / Movs.', 'Balance neto / Total', '% del tipo'],
    sampleRows,
    [
      { min: 12, max: 16 }, // A: Moneda
      { min: 22, max: 32 }, // B: Movimientos / Categoría
      { min: 18, max: 24 }, // C: Total ingresos / Tipo
      { min: 18, max: 24 }, // D: Total gastos / Movimientos
      { min: 18, max: 24 }, // E: Balance neto / Total
      { min: 14, max: 18 }, // F: % del tipo
    ]
  );

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="${dimensionRef}"/>` +
    '<sheetViews><sheetView workbookViewId="0"/></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="21"/>' +
    renderColsXml(colWidths) +
    `<sheetData>${sheetRows.join('')}</sheetData>` +
    '<mergeCells count="2">' +
    '<mergeCell ref="A1:F1"/>' +
    '<mergeCell ref="A2:F2"/>' +
    '</mergeCells>' +
    '</worksheet>'
  );
}

/**
 * Construye los bytes reales de un archivo Excel `.xlsx` (OOXML válido en ZIP STORE)
 * con 2 pestañas diseñadas bajo identidad Celestian: `Movimientos` y `Resumen`.
 */
export function buildFinanceXlsxBytes(
  exportResult: Pick<FinanceExportResult, 'rows' | 'summariesByCurrency' | 'categoryBreakdown'>,
  filters: FinanceExportFilters
): Uint8Array {
  const subtitle = describeFiltersSubtitle(filters, exportResult.rows.length);

  const entries: ZipInputEntry[] = [
    { name: '[Content_Types].xml', content: buildContentTypesXml() },
    { name: '_rels/.rels', content: buildRootRelsXml() },
    { name: 'xl/workbook.xml', content: buildWorkbookXml() },
    { name: 'xl/_rels/workbook.xml.rels', content: buildWorkbookRelsXml() },
    { name: 'xl/styles.xml', content: buildStylesXml() },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: buildMovimientosSheetXml(exportResult.rows, subtitle),
    },
    {
      name: 'xl/worksheets/sheet2.xml',
      content: buildResumenSheetXml(
        exportResult.rows.length,
        exportResult.summariesByCurrency,
        exportResult.categoryBreakdown,
        subtitle
      ),
    },
  ];

  const modDate =
    filters.referenceDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.referenceDate)
      ? new Date(`${filters.referenceDate}T12:00:00`)
      : new Date();

  return packZipStore(entries, modDate);
}

export function triggerFinanceXlsxDownload(bytes: Uint8Array, filename: string): void {
  const safeBytes = new Uint8Array(bytes.byteLength);
  safeBytes.set(bytes);
  const blob = new Blob([safeBytes], { type: XLSX_MIME_TYPE });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.setAttribute('href', url);
  anchor.setAttribute('download', filename);
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
