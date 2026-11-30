import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultState } from './storage';
import {
  buildFinanceExcelExport,
  buildFinanceExportFilename,
  extractFinanceExportSource,
  formatExportMonthChipLabel,
  normalizeSearchText,
  sanitizeCsvTextCell,
} from './financeExcelExport';
import {
  buildFinanceXlsxBytes,
  crc32,
  XLSX_MIME_TYPE,
} from './financeXlsxWriter';
import {
  FinanceExcelExportModal,
  formatExportLivePreviewText,
} from '../components/FinanceExcelExportModal';
import { FinanzasView } from '../components/FinanzasView';
import { ConfigView } from '../components/ConfigView';
import { PrivacyProvider } from '../components/PrivacyAmount';
import type { LifeOSState } from '../types';

const ROOT = process.cwd();
const REF_DATE = '2026-11-29';
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

interface ParsedZipEntry {
  name: string;
  data: Uint8Array;
  text: string;
  crc: number;
  compressionMethod: number;
  flags: number;
}

/**
 * Lector ZIP independiente para verificar firma PK, Central Directory, EOCD,
 * longitudes en bytes UTF-8 reales y CRC-32 de cada entrada.
 */
function parseAndValidateZip(bytes: Uint8Array): Map<string, ParsedZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.ok(bytes.length >= 22, 'Archivo ZIP demasiado pequeño');
  assert.equal(view.getUint32(0, true), 0x04034b50, 'Debe iniciar con firma ZIP Local File Header (PK\\x03\\x04)');

  // Locate EOCD at the end (no comment => last 22 bytes)
  const eocdOffset = bytes.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50, 'Debe terminar con firma EOCD (PK\\x05\\x06)');

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  assert.equal(cdOffset + cdSize, eocdOffset, 'Central Directory debe conectar exactamente con EOCD');

  const result = new Map<string, ParsedZipEntry>();
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    assert.equal(view.getUint32(cursor, true), 0x02014b50, `Entrada CD #${i} debe tener firma PK\\x01\\x02`);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const cdCrc = view.getUint32(cursor + 16, true);
    const compSize = view.getUint32(cursor + 20, true);
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    assert.equal(flags & 0x0800, 0x0800, 'Flag UTF-8 (0x0800) debe estar activo');
    assert.equal(method, 0, 'Método de compresión debe ser STORE (0)');
    assert.equal(compSize, uncompSize, 'En STORE compressedSize === uncompressedSize');

    const name = utf8Decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));

    // Validate matching Local File Header
    assert.equal(view.getUint32(localHeaderOffset, true), 0x04034b50, `Local header inválido para ${name}`);
    const localCrc = view.getUint32(localHeaderOffset + 14, true);
    const localSize = view.getUint32(localHeaderOffset + 22, true);
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);

    assert.equal(localCrc, cdCrc, `CRC-32 local vs CD no coincide para ${name}`);
    assert.equal(localSize, uncompSize, `Tamaño local vs CD no coincide para ${name}`);

    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const data = bytes.subarray(dataStart, dataStart + uncompSize);
    const computedCrc = crc32(data);
    assert.equal(computedCrc, cdCrc, `CRC-32 real de datos no coincide para ${name}`);

    result.set(name, {
      name,
      data,
      text: utf8Decoder.decode(data),
      crc: computedCrc,
      compressionMethod: method,
      flags,
    });

    cursor += 46 + nameLen + extraLen + commentLen;
  }

  assert.equal(cursor, eocdOffset, 'Central Directory debe consumirse por completo');
  return result;
}

function buildFixtureState(): LifeOSState {
  const state = defaultState();
  state.finance.accounts = [
    { id: 'acc-itau', name: 'Banco Itaú', currency: 'UYU', balance: 48000, initialBalance: 20000 },
    { id: 'acc-prex-usd', name: 'Prex Dólares', currency: 'USD', balance: 350, initialBalance: 400 },
  ];
  state.finance.categories = [
    { id: 'Comida', name: 'Alimentación', active: true },
    { id: 'Suscripciones', name: 'Suscripciones', active: true },
    { id: 'Ingresos', name: 'Ingresos', active: true },
    { id: 'Transporte', name: 'Transporte', active: true },
  ];
  state.finance.transfers = [
    {
      id: 'tr-1',
      fromAccountId: 'acc-itau',
      toAccountId: 'acc-prex-usd',
      amount: 10000,
      date: '2026-11-15',
      note: 'Transferencia interna',
    },
  ];
  state.finance.transactions = [
    {
      id: 'tx-salary',
      type: 'ingreso',
      amount: 65000,
      category: 'Ingresos',
      fixed: 'fijo',
      date: '2026-11-05',
      operationTime: '09:15',
      note: 'Salario mensual compañía',
      accountId: 'acc-itau',
      currency: 'UYU',
    },
    {
      id: 'tx-gnoquis',
      type: 'gasto',
      amount: 1250.5,
      category: 'Comida',
      fixed: 'variable',
      date: '2026-11-29',
      note: 'Ñoquis & pasta <La Peña> "29"\x07',
      accountId: 'acc-itau',
      currency: 'UYU',
    },
    {
      id: 'tx-bus-nov',
      type: 'gasto',
      amount: 3751.5,
      category: 'Transporte',
      fixed: 'variable',
      date: '2026-11-22',
      note: 'Nafta ruta',
      accountId: 'acc-itau',
      currency: 'UYU',
    },
    {
      id: 'tx-google-ai',
      type: 'gasto',
      amount: 20,
      category: 'Suscripciones',
      fixed: 'fijo',
      date: '2026-11-18',
      note: 'Google AI Pro',
      accountId: 'acc-prex-usd',
      currency: 'USD',
    },
    {
      id: 'tx-usd-income',
      type: 'ingreso',
      amount: 150.75,
      category: 'Ingresos',
      fixed: 'variable',
      date: '2026-11-20',
      note: 'Consultoría exterior',
      accountId: 'acc-prex-usd',
      currency: 'USD',
    },
    {
      id: 'tx-oct-bus',
      type: 'gasto',
      amount: 980,
      category: 'Transporte',
      fixed: 'variable',
      date: '2026-10-12',
      note: 'Recarga STM octubre',
      accountId: 'acc-itau',
      currency: 'UYU',
    },
    {
      id: 'tx-sep-coffee',
      type: 'gasto',
      amount: 450,
      category: 'Comida',
      fixed: 'variable',
      date: '2026-09-04',
      note: 'Café de especialidad',
      accountId: 'acc-itau',
      currency: 'UYU',
    },
    {
      id: 'tx-mar-old',
      type: 'gasto',
      amount: 3200,
      category: 'Transporte',
      fixed: 'variable',
      date: '2026-03-10',
      note: 'Pasaje interior',
      accountId: 'acc-itau',
      currency: 'UYU',
    },
    {
      id: 'tx-2025',
      type: 'ingreso',
      amount: 22000,
      category: 'Ingresos',
      fixed: 'variable',
      date: '2025-12-20',
      note: 'Aguinaldo 2025',
      accountId: 'acc-itau',
      currency: 'UYU',
    },
  ];
  return state;
}

test('Bloque 41.1A: Empaquetador ZIP puro genera .xlsx válido con firma PK, EOCD, CRC-32 verificado y los 7 archivos OOXML obligatorios', () => {
  const source = extractFinanceExportSource(buildFixtureState());
  const filters = {
    period: 'current_month' as const,
    kind: 'all' as const,
    category: 'all',
    query: '',
    referenceDate: REF_DATE,
  };
  const exportResult = buildFinanceExcelExport(source, filters);
  const bytes = buildFinanceXlsxBytes(exportResult, filters);

  assert.equal(XLSX_MIME_TYPE, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(exportResult.filename, 'celestian-finanzas-2026-11.xlsx');
  assert.equal(
    buildFinanceExportFilename({ period: 'last_3_months', kind: 'all', category: 'all', query: '', referenceDate: REF_DATE }),
    'celestian-finanzas-3-meses-2026-11.xlsx'
  );
  assert.equal(
    buildFinanceExportFilename({ period: 'all', kind: 'all', category: 'all', query: '', referenceDate: REF_DATE }),
    'celestian-finanzas-todo.xlsx'
  );

  // Firma PK\x03\x04 literal
  assert.deepEqual(Array.from(bytes.slice(0, 4)), [0x50, 0x4b, 0x03, 0x04]);

  const entries = parseAndValidateZip(bytes);
  const requiredParts = [
    '[Content_Types].xml',
    '_rels/.rels',
    'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels',
    'xl/styles.xml',
    'xl/worksheets/sheet1.xml',
    'xl/worksheets/sheet2.xml',
  ];
  assert.equal(entries.size, requiredParts.length);
  for (const part of requiredParts) {
    assert.ok(entries.has(part), `Falta parte OOXML obligatoria: ${part}`);
  }

  // Verificar nombres de las 2 pestañas en workbook.xml
  const workbookXml = entries.get('xl/workbook.xml')!.text;
  assert.match(workbookXml, /<sheet name="Movimientos" sheetId="1" r:id="rId1"\/>/);
  assert.match(workbookXml, /<sheet name="Resumen" sheetId="2" r:id="rId2"\/>/);
});

test('Bloque 41.1B: xl/styles.xml respeta orden OOXML, fillId 0 = none, fillId 1 = gray125 y paleta Celestian', () => {
  const source = extractFinanceExportSource(buildFixtureState());
  const filters = {
    period: 'current_month' as const,
    kind: 'all' as const,
    category: 'all',
    query: '',
    referenceDate: REF_DATE,
  };
  const bytes = buildFinanceXlsxBytes(buildFinanceExcelExport(source, filters), filters);
  const stylesXml = parseAndValidateZip(bytes).get('xl/styles.xml')!.text;

  // Orden estricto OOXML: numFmts → fonts → fills → borders → cellStyleXfs → cellXfs
  const idxNumFmts = stylesXml.indexOf('<numFmts');
  const idxFonts = stylesXml.indexOf('<fonts');
  const idxFills = stylesXml.indexOf('<fills');
  const idxBorders = stylesXml.indexOf('<borders');
  const idxCellStyleXfs = stylesXml.indexOf('<cellStyleXfs');
  const idxCellXfs = stylesXml.indexOf('<cellXfs');
  assert.ok(
    idxNumFmts > 0 &&
      idxNumFmts < idxFonts &&
      idxFonts < idxFills &&
      idxFills < idxBorders &&
      idxBorders < idxCellStyleXfs &&
      idxCellStyleXfs < idxCellXfs,
    'xl/styles.xml debe seguir el orden estricto OOXML'
  );

  // Regla obligatoria Excel: fillId 0 = none, fillId 1 = gray125
  const fillsMatch = stylesXml.match(/<fills[^>]*>([\s\S]*?)<\/fills>/);
  assert.ok(fillsMatch);
  const fillTags = fillsMatch[1].match(/<fill>[\s\S]*?<\/fill>/g) || [];
  assert.ok(fillTags.length >= 6);
  assert.match(fillTags[0], /patternType="none"/, 'fillId="0" debe ser patternType="none"');
  assert.match(fillTags[1], /patternType="gray125"/, 'fillId="1" debe ser patternType="gray125"');

  // Identidad Celestian (#4F46E5, #EEF2FF, #F8FAFC, #312E81) + semántica (#047857, #BE123C)
  assert.match(stylesXml, /FF4F46E5/);
  assert.match(stylesXml, /FFEEF2FF/);
  assert.match(stylesXml, /FFF8FAFC/);
  assert.match(stylesXml, /FF312E81/);
  assert.match(stylesXml, /FF047857/);
  assert.match(stylesXml, /FFBE123C/);
  assert.match(stylesXml, /formatCode="#,##0\.00;-#,##0\.00;0"/);
  assert.match(stylesXml, /formatCode="0\.0%"/);
});

test('Bloque 41.1C: sheet1.xml (Movimientos) incluye congelado ySplit=4, autoFilter, cols auto-ajustados, UTF-8 íntegro, escape XML y anti-inyección de fórmulas', () => {
  const state = buildFixtureState();
  // Agregar casos de inyección de fórmulas y caracteres XML especiales
  state.finance.transactions.push(
    { id: 'inj-1', type: 'gasto', amount: 500.25, category: 'Comida', fixed: 'variable', date: '2026-11-28', note: '=SUM(A1)', accountId: 'acc-itau', currency: 'UYU' },
    { id: 'inj-2', type: 'gasto', amount: 120, category: 'Comida', fixed: 'variable', date: '2026-11-27', note: '+cmd', accountId: 'acc-itau', currency: 'UYU' },
    { id: 'inj-3', type: 'gasto', amount: 80, category: 'Comida', fixed: 'variable', date: '2026-11-26', note: '-1+1', accountId: 'acc-itau', currency: 'UYU' },
    { id: 'inj-4', type: 'ingreso', amount: 900, category: 'Ingresos', fixed: 'variable', date: '2026-11-25', note: '@foo', accountId: 'acc-itau', currency: 'UYU' }
  );

  const source = extractFinanceExportSource(state);
  const filters = {
    period: 'current_month' as const,
    kind: 'all' as const,
    category: 'all',
    query: '',
    referenceDate: REF_DATE,
  };
  const exportResult = buildFinanceExcelExport(source, filters);
  const bytes = buildFinanceXlsxBytes(exportResult, filters);
  const sheet1 = parseAndValidateZip(bytes).get('xl/worksheets/sheet1.xml')!.text;

  // Congelado fila 4, autofiltro, anchos dinámicos y merge de cabecera
  assert.match(sheet1, /<pane ySplit="4" topLeftCell="A5"[^>]*state="frozen"\/>/);
  assert.match(sheet1, /<autoFilter ref="A4:H13"\/>/);
  assert.match(sheet1, /<cols><col min="1" max="1" width="[\d.]+" customWidth="1"\/>/);
  assert.match(sheet1, /<mergeCell ref="A1:H1"\/>/);
  assert.match(sheet1, /<mergeCell ref="A2:H2"\/>/);
  assert.match(sheet1, /Celestian LifeOS · Movimientos financieros/);

  // Tildes/ñ intactas + escape XML (&, <, >, ") + remoción de control char \x07
  assert.ok(sheet1.includes('Alimentación'));
  assert.ok(sheet1.includes('Banco Itaú'));
  assert.ok(sheet1.includes('Ñoquis &amp; pasta &lt;La Peña&gt; &quot;29&quot;'));
  assert.equal(sheet1.includes('\x07'), false, 'No deben quedar caracteres de control XML inválidos');

  // Transferencias internas jamás incluidas en Movimientos
  assert.equal(sheet1.includes('Transferencia interna'), false);

  // Protección anti-inyección de fórmulas en texto libre SIN corromper montos negativos
  assert.equal(sanitizeCsvTextCell('=SUM(A1)'), "'=SUM(A1)");
  assert.ok(sheet1.includes('&apos;=SUM(A1)'));
  assert.ok(sheet1.includes('&apos;+cmd'));
  assert.ok(sheet1.includes('&apos;-1+1'));
  assert.ok(sheet1.includes('&apos;@foo'));
  assert.ok(sheet1.includes('<v>-500.25</v>'), 'Monto negativo debe ser número limpio sin comilla');
  assert.ok(sheet1.includes('<v>-120</v>'));
  assert.ok(sheet1.includes('<v>900</v>'));
});

test('Bloque 41.1D: sheet2.xml (Resumen) separa monedas (UYU y USD) con fórmulas COUNTIF/SUMIFS + valores cacheados exactos y desglose por categoría sumando 100%', () => {
  const source = extractFinanceExportSource(buildFixtureState());
  const filters = {
    period: 'current_month' as const,
    kind: 'all' as const,
    category: 'all',
    query: '',
    referenceDate: REF_DATE,
  };
  const exportResult = buildFinanceExcelExport(source, filters);
  const bytes = buildFinanceXlsxBytes(exportResult, filters);
  const sheet2 = parseAndValidateZip(bytes).get('xl/worksheets/sheet2.xml')!.text;

  // 5 movimientos en noviembre: 3 UYU (+65000, -1250.50, -3751.50 => gastos -5002, neto +59998) y 2 USD (+150.75, -20 => neto +130.75)
  assert.equal(exportResult.rows.length, 5);
  assert.equal(exportResult.summariesByCurrency.length, 2);

  // Verificar fórmulas OOXML reales + valores cacheados exactos en Tabla A (fila 6 = UYU, fila 7 = USD)
  assert.match(sheet2, /Celestian LifeOS · Resumen financiero/);
  assert.ok(sheet2.includes('<f>COUNTIF(Movimientos!$F$5:$F$9,A6)</f><v>3</v>'));
  assert.ok(
    sheet2.includes(
      '<f>SUMIFS(Movimientos!$G$5:$G$9,Movimientos!$F$5:$F$9,A6,Movimientos!$G$5:$G$9,&quot;&gt;0&quot;)</f><v>65000</v>'
    )
  );
  assert.ok(
    sheet2.includes(
      '<f>SUMIFS(Movimientos!$G$5:$G$9,Movimientos!$F$5:$F$9,A6,Movimientos!$G$5:$G$9,&quot;&lt;0&quot;)</f><v>-5002</v>'
    )
  );
  assert.ok(sheet2.includes('<f>C6+D6</f><v>59998</v>'));

  // USD en fila 7
  assert.ok(sheet2.includes('<f>COUNTIF(Movimientos!$F$5:$F$9,A7)</f><v>2</v>'));
  assert.ok(
    sheet2.includes(
      '<f>SUMIFS(Movimientos!$G$5:$G$9,Movimientos!$F$5:$F$9,A7,Movimientos!$G$5:$G$9,&quot;&gt;0&quot;)</f><v>150.75</v>'
    )
  );
  assert.ok(
    sheet2.includes(
      '<f>SUMIFS(Movimientos!$G$5:$G$9,Movimientos!$F$5:$F$9,A7,Movimientos!$G$5:$G$9,&quot;&lt;0&quot;)</f><v>-20</v>'
    )
  );
  assert.ok(sheet2.includes('<f>C7+D7</f><v>130.75</v>'));

  // Tabla B: Desglose por categoría con porcentajes que suman exactamente 100% (1.0) por (moneda, tipo)
  assert.ok(sheet2.includes('Desglose por categoría (separado por moneda)'));
  assert.match(sheet2, /COUNTIFS\(Movimientos!\$F\$5:\$F\$9,A\d+,Movimientos!\$C\$5:\$C\$9,B\d+,Movimientos!\$B\$5:\$B\$9,C\d+\)/);
  assert.match(sheet2, /IF\([CD]\d+=0,0,E\d+\/[CD]\d+\)/);

  const shareByGroup = new Map<string, number>();
  for (const item of exportResult.categoryBreakdown) {
    const key = `${item.currency}::${item.typeLabel}`;
    shareByGroup.set(key, (shareByGroup.get(key) || 0) + item.share);
  }
  for (const [groupKey, sumShare] of shareByGroup.entries()) {
    assert.ok(
      Math.abs(sumShare - 1) < 1e-9,
      `La suma de % del tipo para ${groupKey} debe ser 100% (1.0), obtenido ${sumShare}`
    );
  }
  // UYU Gastos: Transporte (-3751.50 = 75%) primero por monto absoluto descendente, luego Alimentación (-1250.50 = 25%)
  const uyuExpenses = exportResult.categoryBreakdown.filter(
    (c) => c.currency === 'UYU' && c.typeLabel === 'Gasto'
  );
  assert.deepEqual(
    uyuExpenses.map((c) => c.category),
    ['Transporte', 'Alimentación']
  );
  assert.ok(Math.abs(uyuExpenses[0].share - 0.75) < 1e-6);
  assert.ok(Math.abs(uyuExpenses[1].share - 0.25) < 1e-6);
});

test('Bloque 41.1E: Filtrado determinista por periodo (incluyendo activeMonth), tipo, categoría y palabra clave sin tildes', () => {
  const source = extractFinanceExportSource(buildFixtureState());

  const activeOctober = buildFinanceExcelExport(source, {
    period: 'current_month',
    activeMonth: '2026-10',
    kind: 'all',
    category: 'all',
    query: '',
    referenceDate: REF_DATE,
  });
  assert.deepEqual(activeOctober.rows.map((r) => r.id), ['tx-oct-bus']);
  assert.equal(formatExportMonthChipLabel('2026-11', REF_DATE), 'Este mes');
  assert.match(formatExportMonthChipLabel('2026-10', REF_DATE), /Oct 2026/i);

  const last3Months = buildFinanceExcelExport(source, {
    period: 'last_3_months',
    kind: 'all',
    category: 'all',
    query: '',
    referenceDate: REF_DATE,
  });
  assert.equal(last3Months.rows.length, 7);

  const onlyGoogle = buildFinanceExcelExport(source, {
    period: 'all',
    kind: 'expense',
    category: 'all',
    query: 'google ai pró',
    referenceDate: REF_DATE,
  });
  assert.deepEqual(onlyGoogle.rows.map((r) => r.id), ['tx-google-ai']);
  assert.equal(normalizeSearchText('Alimentación  Ñoquis'), 'alimentacion noquis');
});

test('Bloque 41.1F: Pulido del modal (.xlsx, subtítulo en 1 línea, 1 único CTA sólido #4F46E5, espacios alrededor de · y Modo Privacidad)', () => {
  const state = buildFixtureState();

  const normalHtml = renderToStaticMarkup(
    <PrivacyProvider active={false}>
      <FinanceExcelExportModal
        open={true}
        onClose={() => {}}
        state={state}
        initialPeriod="current_month"
        referenceDate={REF_DATE}
      />
    </PrivacyProvider>
  );

  // 1) Título y subtítulo limpio de 1 línea en .xlsx
  assert.match(normalHtml, /celestian-modal-backdrop/);
  assert.match(normalHtml, /celestian-modal-panel/);
  assert.match(normalHtml, /Exportar a Excel \(\.xlsx\)/);
  assert.match(normalHtml, /Listo para Excel · totales por moneda/);
  assert.match(normalHtml, /Exportar Excel \(\.xlsx\)/);

  // 2) Un ÚNICO botón con relleno sólido bg-[#4F46E5] en todo el modal (Tipo usa tintado sobrio bg-indigo-500/15)
  const solidIndigoMatches = normalHtml.match(/bg-\[#4F46E5\]/g) || [];
  assert.equal(
    solidIndigoMatches.length,
    1,
    `Debe existir exactamente 1 CTA sólido #4F46E5 en el modal (encontrados: ${solidIndigoMatches.length})`
  );
  // Grupo Tipo debe aplicar el estilo tintado bg-indigo-500/15 border-indigo-500/40 al activo
  assert.match(
    normalHtml,
    /aria-label="Tipo de movimientos"[\s\S]*?aria-pressed="true"[^>]*class="[^"]*bg-indigo-500\/15 border-indigo-500\/40/
  );
  assert.doesNotMatch(normalHtml, /text-blue-|bg-blue-|text-sky-|bg-sky-|var\(--blue\)/);

  // 3) Espacios explícitos alrededor de · en la vista previa
  const previewText = formatExportLivePreviewText(
    5,
    buildFinanceExcelExport(extractFinanceExportSource(state), {
      period: 'current_month',
      kind: 'all',
      category: 'all',
      query: '',
      referenceDate: REF_DATE,
    }).summariesByCurrency,
    false
  );
  assert.match(previewText, /^5 movimientos · UYU \+\$U 59\.998 · USD \+US\$ 130,75$/);
  assert.match(normalHtml, /mx-1\.5[^>]*> · <\/span>/);

  // 4) Estado vacío deshabilita el CTA
  const emptyHtml = renderToStaticMarkup(
    <PrivacyProvider active={false}>
      <FinanceExcelExportModal
        open={true}
        onClose={() => {}}
        state={state}
        initialPeriod="current_month"
        initialQuery="inexistente-xyz-999"
        referenceDate={REF_DATE}
      />
    </PrivacyProvider>
  );
  assert.match(emptyHtml, /Sin movimientos con estos filtros/);
  assert.match(emptyHtml, /<button[^>]*disabled=""[^>]*>[\s\S]*?Exportar Excel \(\.xlsx\)/);

  // 5) Modo Privacidad oculta montos y exige confirmación inline con copy .xlsx + CTA Sí, descargar Excel
  const privateConfirmHtml = renderToStaticMarkup(
    <PrivacyProvider active={true}>
      <FinanceExcelExportModal
        open={true}
        onClose={() => {}}
        state={state}
        initialPeriod="current_month"
        initialPendingPrivacyConfirm={true}
        referenceDate={REF_DATE}
      />
    </PrivacyProvider>
  );
  assert.match(privateConfirmHtml, /Montos ocultos por Modo Privacidad/);
  assert.doesNotMatch(privateConfirmHtml, /59\.998|130,75/);
  assert.match(privateConfirmHtml, /data-finance-export-privacy-confirm="true"/);
  assert.match(privateConfirmHtml, /\.xlsx/);
  assert.match(privateConfirmHtml, /fuera de la bóveda cifrada/);
  assert.match(privateConfirmHtml, /Sí, descargar Excel/);
});

test('Bloque 41.1G: Accesos en FinanzasView y Configuración → Copias y Datos (.xlsx) aislados en chunk lazy (0 kB en index-*.js)', () => {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const mem = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => mem.set(k, String(v)),
      removeItem: (k: string) => mem.delete(k),
      clear: () => mem.clear(),
    },
  });

  try {
    const state = buildFixtureState();

    const financeHtml = renderToStaticMarkup(
      <PrivacyProvider active={false}>
        <FinanzasView state={state} initialTab="movimientos" onUpdateState={() => true} />
      </PrivacyProvider>
    );
    assert.match(financeHtml, /Exportar Excel/);

    const configCopiasHtml = renderToStaticMarkup(
      <PrivacyProvider active={false}>
        <ConfigView
          state={state}
          onUpdateState={() => true}
          onExportJSON={() => {}}
          initialTab="copias"
        />
      </PrivacyProvider>
    );
    assert.match(configCopiasHtml, /Exportar Finanzas a Excel \(\.xlsx\)/);

    const finanzasSrc = fs.readFileSync(path.join(ROOT, 'src/components/FinanzasView.tsx'), 'utf8');
    const configSrc = fs.readFileSync(path.join(ROOT, 'src/components/ConfigView.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');

    assert.match(finanzasSrc, /lazyWithPreload\([\s\S]*?import\(['"]\.\/FinanceExcelExportModal['"]\)/);
    assert.match(configSrc, /lazyWithPreload\([\s\S]*?import\(['"]\.\/FinanceExcelExportModal['"]\)/);
    assert.doesNotMatch(appSrc, /FinanceExcelExportModal|financeExcelExport|financeXlsxWriter/);
  } finally {
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete (globalThis as Record<string, unknown>).localStorage;
  }
});
