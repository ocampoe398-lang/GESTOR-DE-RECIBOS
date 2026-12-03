import fs from 'fs';
import path from 'path';
import { PDFDocument } from 'pdf-lib';
import { PNG } from 'pngjs';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  OUTPUT_DIR,
  SIGNATURE_FILE,
  getConfig,
  getEmployees,
  saveEmployees,
  saveBatch,
  getBatch,
  normalizeCuil,
  normalizeName,
  sanitizeFilename
} from './storage.js';

/**
 * Loads signature PNG, optionally removes white background with soft alpha feathering,
 * and trims excess transparent margins so centering/sizing is predictable.
 */
export function prepareSignaturePng(signaturePath = SIGNATURE_FILE, options = {}) {
  const { removeWhiteBg = true, whiteThreshold = 235 } = options;
  if (!fs.existsSync(signaturePath)) {
    throw new Error('No se encontró la imagen de firma. Subí una firma en la pestaña "Firma del Empleador".');
  }

  const rawBuffer = fs.readFileSync(signaturePath);
  const png = PNG.sync.read(rawBuffer);

  if (removeWhiteBg) {
    const featherRange = 18;
    const lowCut = Math.max(0, whiteThreshold - featherRange);

    for (let i = 0; i < png.data.length; i += 4) {
      const r = png.data[i];
      const g = png.data[i + 1];
      const b = png.data[i + 2];
      const a = png.data[i + 3];
      if (a === 0) continue;

      const minChannel = Math.min(r, g, b);
      const maxChannel = Math.max(r, g, b);
      const saturation = maxChannel - minChannel;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      // Only treat near-neutral bright pixels as white background (preserves blue ink strokes)
      if (lum >= whiteThreshold && saturation < 18) {
        png.data[i + 3] = 0;
      } else if (lum > lowCut && saturation < 22) {
        const factor = (whiteThreshold - lum) / (whiteThreshold - lowCut);
        png.data[i + 3] = Math.round(a * Math.max(0, Math.min(1, factor)));
      }
    }
  }

  // Auto-trim transparent margins (leaving 4px padding)
  let minX = png.width;
  let minY = png.height;
  let maxX = 0;
  let maxY = 0;
  let hasContent = false;

  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const idx = (png.width * y + x) << 2;
      if (png.data[idx + 3] > 12) {
        hasContent = true;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (!hasContent) {
    return PNG.sync.write(png);
  }

  const pad = 4;
  const cropX = Math.max(0, minX - pad);
  const cropY = Math.max(0, minY - pad);
  const cropW = Math.min(png.width - cropX, maxX - minX + 1 + pad * 2);
  const cropH = Math.min(png.height - cropY, maxY - minY + 1 + pad * 2);

  const trimmed = new PNG({ width: cropW, height: cropH });
  PNG.bitblt(png, trimmed, cropX, cropY, cropW, cropH, 0, 0);
  return PNG.sync.write(trimmed);
}

/**
 * Extracts structured metadata and exact signature anchor coordinates from every page of a PDF.
 */
export async function analyzePdfPages(pdfBuffer) {
  const data = new Uint8Array(pdfBuffer);
  const loadingTask = pdfjsLib.getDocument({
    data,
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0
  });
  const pdfDoc = await loadingTask.promise;
  const pages = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });
    const textContent = await page.getTextContent();

    const items = textContent.items
      .filter((it) => it.str && it.str.trim().length > 0)
      .map((it) => ({
        str: it.str.trim(),
        x: it.transform[4],
        y: it.transform[5],
        width: it.width || 0,
        height: it.height || Math.abs(it.transform[3]) || 10
      }));

    // Build visual lines grouped by Y coordinate
    const lines = [];
    for (const item of items) {
      let line = lines.find((l) => Math.abs(l.y - item.y) <= 3.5);
      if (!line) {
        line = { y: item.y, items: [] };
        lines.push(line);
      }
      line.items.push(item);
    }
    lines.sort((a, b) => b.y - a.y);
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      line.text = line.items.map((i) => i.str).join(' ');
    }

    const fullText = lines.map((l) => l.text).join('\n');

    // 1. Extract CUIL
    const cuilMatch = fullText.match(/\b(20|23|24|27|30|33|34)-?\d{8}-?\d\b/g);
    let cuil = '';
    if (cuilMatch) {
      // Skip employer CUIT (starts with 30/33/34) if a personal CUIL (20/23/24/27) exists
      const personalCuil = cuilMatch.find((c) => /^(20|23|24|27)/.test(c));
      cuil = personalCuil || cuilMatch[cuilMatch.length - 1];
      if (!cuil.includes('-') && cuil.length === 11) {
        cuil = `${cuil.slice(0, 2)}-${cuil.slice(2, 10)}-${cuil.slice(10)}`;
      }
    }

    // 2. Extract APELLIDO Y NOMBRE and N° LEGAJO using header column coordinates
    let nombre = '';
    let legajo = '';

    const nombreHeader = items.find((i) => /APELLIDO\s+Y\s+NOMBRE/i.test(i.str));
    const legajoHeader = items.find((i) => /LEGAJO/i.test(i.str));
    const anioHeader = items.find((i) => /^AÑO$/i.test(i.str));
    const remHeader = items.find((i) => /REM\.?\s*ASIGNADA/i.test(i.str));

    if (nombreHeader) {
      const minX = anioHeader ? anioHeader.x + anioHeader.width + 2 : nombreHeader.x - 100;
      const maxX = legajoHeader ? legajoHeader.x - 4 : nombreHeader.x + nombreHeader.width + 90;
      const belowNombre = items
        .filter(
          (i) =>
            i.y < nombreHeader.y - 2 &&
            i.y > nombreHeader.y - 24 &&
            i.x >= minX &&
            i.x <= maxX &&
            !/FECHA\s+RECONOCIDA|ANTIGÜEDAD|ANTIGUEDAD|CALIFICACI[ÓO]N\s+PROFESIONAL|FECHA\s+INGRESO/i.test(i.str)
        )
        .sort((a, b) => b.y - a.y);

      if (belowNombre.length > 0) {
        const targetY = belowNombre[0].y;
        const sameRow = belowNombre
          .filter((i) => Math.abs(i.y - targetY) <= 3.5)
          .sort((a, b) => a.x - b.x);
        nombre = sameRow.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
      }
    }

    if (legajoHeader) {
      const legMinX = legajoHeader.x - 15;
      const legMaxX = remHeader ? remHeader.x - 4 : legajoHeader.x + legajoHeader.width + 25;
      const legItems = items
        .filter(
          (i) =>
            i.y < legajoHeader.y - 2 &&
            i.y > legajoHeader.y - 24 &&
            i.x >= legMinX &&
            i.x <= legMaxX &&
            /^\d+$/.test(i.str)
        )
        .sort((a, b) => b.y - a.y);

      if (legItems.length > 0) {
        legajo = legItems[0].str;
      }
    }

    // Fallback regex parsing if column coordinates didn't match
    if (!nombre) {
      const rowMatch = fullText.match(
        /APELLIDO\s+Y\s+NOMBRE[^\n]*\n[^\n]*?\b(?:0?[1-9]|1[0-2])\s+20\d{2}\s+([A-ZÑÁÉÍÓÚÜ][A-ZÑÁÉÍÓÚÜ.\s]+?)\s+(\d{1,5})\s+[\d.,]+/i
      );
      if (rowMatch) {
        nombre = rowMatch[1].replace(/\s+/g, ' ').trim();
        if (!legajo) legajo = rowMatch[2].trim();
      }
    }

    // 3. Extract PERIODO DE PAGO using header coordinates (only the single value row right below the header)
    let periodo = '';
    const periodoPagoHeader = items.find((i) => /PERIODO\s+DE\s+PAGO/i.test(i.str));
    if (periodoPagoHeader) {
      const pMinX = periodoPagoHeader.x - 95;
      const pMaxX = periodoPagoHeader.x + periodoPagoHeader.width + 95;
      const belowCandidates = items
        .filter(
          (i) =>
            i.y < periodoPagoHeader.y - 2 &&
            i.y > periodoPagoHeader.y - 20 &&
            i.x >= pMinX &&
            i.x <= pMaxX &&
            !/\$/.test(i.str)
        )
        .sort((a, b) => b.y - a.y);

      if (belowCandidates.length > 0) {
        const targetY = belowCandidates[0].y;
        const sameRowItems = belowCandidates
          .filter((i) => Math.abs(i.y - targetY) <= 3.5)
          .sort((a, b) => a.x - b.x);
        periodo = sameRowItems
          .map((i) => i.str)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
    }
    if (!periodo) {
      const pMatch = fullText.match(/(\d+[°º]?\s*QUINCENA\s+[A-ZÑ]+\s+(?:DE\s+)?20\d{2})/i);
      if (pMatch) {
        periodo = pMatch[1].trim();
      } else {
        const mMatch = fullText.match(
          /\b(ENERO|FEBRERO|MARZO|ABRIL|MAYO|JUNIO|JULIO|AGOSTO|SEPTIEMBRE|SETIEMBRE|OCTUBRE|NOVIEMBRE|DICIEMBRE)\s+(?:DE\s+)?(20\d{2})\b/i
        );
        if (mMatch) periodo = `${mMatch[1]} ${mMatch[2]}`.toUpperCase();
      }
    }

    // 4. Extract SUELDO NETO (for visual verification in table)
    let sueldoNeto = '';
    const netoLine = lines.find((l) => /SUELDO\s+NETO/i.test(l.text));
    if (netoLine) {
      const m = netoLine.text.match(/\$\s*[\d.,]+/);
      if (m) sueldoNeto = m[0];
    }

    // 5. Find exact anchor for "FIRMA DEL EMPLEADOR"
    let anchor = null;
    const firmaEmpItem = items.find((i) => /FIRMA\s+DEL\s+EMPLEADOR/i.test(i.str));
    if (firmaEmpItem) {
      anchor = {
        centerX: firmaEmpItem.x + firmaEmpItem.width / 2,
        y: firmaEmpItem.y,
        detected: true
      };
    } else {
      // Check if "FIRMA DEL EMPLEADOR" is split across multiple text items on the same bottom-right line
      const bottomLines = lines.filter((l) => l.y < viewport.height * 0.2);
      for (const line of bottomLines) {
        if (/FIRMA\s+DEL\s+EMPLEADOR/i.test(line.text)) {
          const rightItems = line.items.filter((i) => i.x > viewport.width * 0.6);
          if (rightItems.length > 0) {
            const first = rightItems[0];
            const last = rightItems[rightItems.length - 1];
            anchor = {
              centerX: (first.x + (last.x + last.width)) / 2,
              y: first.y,
              detected: true
            };
            break;
          }
        }
      }
    }

    if (!anchor) {
      // Sensible fallback in bottom-right signature box (standard A4 layout)
      anchor = {
        centerX: viewport.width * 0.83,
        y: viewport.height * 0.043,
        detected: false
      };
    }

    pages.push({
      pageIndex: pageNum - 1,
      pageNumber: pageNum,
      width: viewport.width,
      height: viewport.height,
      nombre: nombre || `EMPLEADO PAGINA ${pageNum}`,
      legajo,
      cuil,
      periodo,
      sueldoNeto,
      anchor
    });
  }

  await pdfDoc.destroy();
  return pages;
}

function formatFilename(pattern, item) {
  const cleanPeriodo = (item.periodo || 'RECIBO')
    .replace(/\s+DE\s+(20\d{2})$/i, ' $1')
    .trim();

  const rendered = (pattern || '{NOMBRE} - {PERIODO}')
    .replace(/\{NOMBRE\}/gi, item.nombre || 'SIN NOMBRE')
    .replace(/\{PERIODO\}/gi, cleanPeriodo)
    .replace(/\{LEGAJO\}/gi, item.legajo ? String(item.legajo).padStart(2, '0') : '00')
    .replace(/\{CUIL\}/gi, item.cuil || '');

  return `${sanitizeFilename(rendered)}.pdf`;
}

function nameTokenKey(name) {
  return normalizeName(name)
    .split(' ')
    .filter((w) => w.length > 1)
    .sort()
    .join(' ');
}

function matchEmployee(pageMeta, employees) {
  const targetCuil = normalizeCuil(pageMeta.cuil);
  if (targetCuil) {
    const byCuil = employees.find((e) => normalizeCuil(e.cuil) === targetCuil);
    if (byCuil) return byCuil;
  }

  if (pageMeta.legajo) {
    const byLegajo = employees.find(
      (e) => e.legajo && String(e.legajo).trim() === String(pageMeta.legajo).trim()
    );
    if (byLegajo) return byLegajo;
  }

  const targetName = normalizeName(pageMeta.nombre);
  if (targetName) {
    const byName = employees.find((e) => normalizeName(e.nombre) === targetName);
    if (byName) return byName;

    const targetTokens = nameTokenKey(pageMeta.nombre);
    if (targetTokens) {
      const byTokens = employees.find((e) => nameTokenKey(e.nombre) === targetTokens);
      if (byTokens) return byTokens;
    }
  }

  return null;
}

/**
 * Generates individual signed PDFs from a source PDF file and saves a batch record.
 */
export async function processPayrollPdf({ sourcePdfPath, originalFilename, existingBatchId = null }) {
  const config = getConfig();
  const employees = getEmployees();
  let employeesChanged = false;

  const pdfBuffer = fs.readFileSync(sourcePdfPath);
  const pagesMeta = await analyzePdfPages(pdfBuffer);

  const srcPdf = await PDFDocument.load(pdfBuffer);
  const sigPngBytes = prepareSignaturePng(SIGNATURE_FILE, config.signature);

  const detectedPeriodo =
    pagesMeta.find((p) => p.periodo)?.periodo ||
    `LOTE ${new Date().toISOString().slice(0, 10)}`;

  const cleanPeriodoFolder = sanitizeFilename(
    detectedPeriodo.replace(/\s+DE\s+(20\d{2})$/i, ' $1')
  );

  const existingBatch = existingBatchId ? getBatch(existingBatchId) : null;
  const batchId = existingBatchId || `lote-${Date.now()}`;
  const batchOutputDir = existingBatch?.outputDir || path.join(OUTPUT_DIR, cleanPeriodoFolder);

  if (!fs.existsSync(batchOutputDir)) {
    fs.mkdirSync(batchOutputDir, { recursive: true });
  }

  const usedFilenames = new Set();
  const items = [];

  for (const pageMeta of pagesMeta) {
    let employee = matchEmployee(pageMeta, employees);

    // Auto-register any new employee found in future payroll PDFs
    if (!employee && pageMeta.nombre && !pageMeta.nombre.startsWith('EMPLEADO PAGINA')) {
      employee = {
        id: `emp-${pageMeta.legajo || Date.now()}-${Math.floor(Math.random() * 1000)}`,
        legajo: pageMeta.legajo || '',
        nombre: pageMeta.nombre,
        cuil: pageMeta.cuil || '',
        telefono: '',
        activo: true
      };
      employees.push(employee);
      employeesChanged = true;
    }

    // Create 1-page signed PDF
    const outPdf = await PDFDocument.create();
    const [copiedPage] = await outPdf.copyPages(srcPdf, [pageMeta.pageIndex]);
    outPdf.addPage(copiedPage);

    const pngImage = await outPdf.embedPng(sigPngBytes);
    const sigWidth = Number(config.signature.width) || 76;
    const sigHeight = (pngImage.height / pngImage.width) * sigWidth;
    const offsetX = Number.isFinite(Number(config.signature.offsetX)) ? Number(config.signature.offsetX) : 0;
    const offsetY = Number.isFinite(Number(config.signature.offsetY)) ? Number(config.signature.offsetY) : 4;
    const opacity = Number(config.signature.opacity ?? 1);

    const drawX = pageMeta.anchor.centerX - sigWidth / 2 + offsetX;
    const drawY = pageMeta.anchor.y + offsetY;

    copiedPage.drawImage(pngImage, {
      x: drawX,
      y: drawY,
      width: sigWidth,
      height: sigHeight,
      opacity: Math.max(0.1, Math.min(1, opacity))
    });

    const outBytes = await outPdf.save();

    let filename = formatFilename(config.filenamePattern, {
      nombre: employee?.nombre || pageMeta.nombre,
      periodo: pageMeta.periodo || detectedPeriodo,
      legajo: pageMeta.legajo || employee?.legajo || '',
      cuil: pageMeta.cuil || employee?.cuil || ''
    });

    if (usedFilenames.has(filename.toLowerCase())) {
      const base = filename.replace(/\.pdf$/i, '');
      filename = `${base} (p${pageMeta.pageNumber}).pdf`;
    }
    usedFilenames.add(filename.toLowerCase());

    const outputPath = path.join(batchOutputDir, filename);
    fs.writeFileSync(outputPath, outBytes);

    // Preserve previous WhatsApp send status if regenerating the same batch
    const prevItem = existingBatch?.items?.find((it) => it.pageNumber === pageMeta.pageNumber);

    items.push({
      id: prevItem?.id || `item-${pageMeta.pageNumber}`,
      pageNumber: pageMeta.pageNumber,
      employeeId: employee?.id || null,
      legajo: pageMeta.legajo || employee?.legajo || '',
      nombre: employee?.nombre || pageMeta.nombre,
      cuil: pageMeta.cuil || employee?.cuil || '',
      periodo: pageMeta.periodo || detectedPeriodo,
      sueldoNeto: pageMeta.sueldoNeto || '',
      telefono: employee?.telefono || '',
      filename,
      filePath: outputPath,
      anchorDetected: pageMeta.anchor.detected,
      status: prevItem?.status || 'pending', // 'pending' | 'sent' | 'error'
      messageId: prevItem?.messageId || null,
      sentAt: prevItem?.sentAt || null,
      errorMessage: prevItem?.errorMessage || null
    });
  }

  if (employeesChanged) {
    saveEmployees(employees);
  }

  const batch = {
    id: batchId,
    createdAt: existingBatch?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    originalFilename,
    sourcePdfPath,
    periodo: detectedPeriodo,
    outputDir: batchOutputDir,
    signatureSettingsUsed: { ...config.signature },
    items
  };

  saveBatch(batch);
  return batch;
}

/**
 * Generates a single-page preview PDF in memory (for instant live signature calibration).
 */
export async function generatePreviewPdfBuffer(sourcePdfPath, pageNumber = 1, signatureOverride = null) {
  const config = getConfig();
  const sigConfig = { ...config.signature, ...(signatureOverride || {}) };
  const pdfBuffer = fs.readFileSync(sourcePdfPath);
  const pagesMeta = await analyzePdfPages(pdfBuffer);
  const pageMeta = pagesMeta[Math.max(0, Math.min(pagesMeta.length - 1, pageNumber - 1))];

  const srcPdf = await PDFDocument.load(pdfBuffer);
  const sigPngBytes = prepareSignaturePng(SIGNATURE_FILE, sigConfig);

  const outPdf = await PDFDocument.create();
  const [copiedPage] = await outPdf.copyPages(srcPdf, [pageMeta.pageIndex]);
  outPdf.addPage(copiedPage);

  const pngImage = await outPdf.embedPng(sigPngBytes);
  const sigWidth = Number(sigConfig.width) || 76;
  const sigHeight = (pngImage.height / pngImage.width) * sigWidth;
  const offsetX = Number.isFinite(Number(sigConfig.offsetX)) ? Number(sigConfig.offsetX) : 0;
  const offsetY = Number.isFinite(Number(sigConfig.offsetY)) ? Number(sigConfig.offsetY) : 4;
  const opacity = Number(sigConfig.opacity ?? 1);

  copiedPage.drawImage(pngImage, {
    x: pageMeta.anchor.centerX - sigWidth / 2 + offsetX,
    y: pageMeta.anchor.y + offsetY,
    width: sigWidth,
    height: sigHeight,
    opacity: Math.max(0.1, Math.min(1, opacity))
  });

  const outBytes = await outPdf.save();
  return Buffer.from(outBytes);
}

/**
 * Returns page dimensions, exact "FIRMA DEL EMPLEADOR" anchor coordinates,
 * and an unsigned single-page PDF buffer for 60 FPS live interactive calibration.
 */
export async function getUnsignedPageInfo(sourcePdfPath, pageNumber = 1) {
  const pdfBuffer = fs.readFileSync(sourcePdfPath);
  const pagesMeta = await analyzePdfPages(pdfBuffer);
  const pageMeta = pagesMeta[Math.max(0, Math.min(pagesMeta.length - 1, pageNumber - 1))];

  const srcPdf = await PDFDocument.load(pdfBuffer);
  const outPdf = await PDFDocument.create();
  const [copiedPage] = await outPdf.copyPages(srcPdf, [pageMeta.pageIndex]);
  outPdf.addPage(copiedPage);
  const unsignedBytes = await outPdf.save();

  return {
    pageNumber: pageMeta.pageNumber,
    width: pageMeta.width,
    height: pageMeta.height,
    anchor: pageMeta.anchor,
    pdfBuffer: Buffer.from(unsignedBytes)
  };
}
