import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {
  ROOT_DIR,
  UPLOADS_DIR,
  SIGNATURE_FILE,
  ensureDirectories,
  getConfig,
  saveConfig,
  getEmployees,
  saveEmployees,
  getBatch,
  saveBatch,
  listBatches,
  normalizeCuil,
  normalizeName
} from './src/storage.js';
import {
  prepareSignaturePng,
  processPayrollPdf,
  generatePreviewPdfBuffer,
  getUnsignedPageInfo
} from './src/pdfService.js';
import {
  normalizePhone,
  testWhatsAppConnection,
  sendReceiptViaWhatsApp
} from './src/whatsappService.js';
import {
  getQrStatus,
  startWhatsAppQr,
  stopWhatsAppQr,
  sendReceiptViaQr
} from './src/whatsappQrService.js';

ensureDirectories();

const app = express();
const PORT = Number(process.env.PORT) || 3456;

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(ROOT_DIR, 'public')));
app.use('/vendor/pdfjs', express.static(path.join(ROOT_DIR, 'node_modules/pdfjs-dist/build')));

// Multer storage for PDFs and imports
const pdfStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${safe}`);
  }
});
const uploadPdf = multer({ storage: pdfStorage, limits: { fileSize: 80 * 1024 * 1024 } });
const uploadMemory = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// Active send jobs tracker (in-memory for live progress + cancel)
const activeJobs = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function syncBatchWithEmployees(batch) {
  if (!batch) return null;
  const employees = getEmployees();
  let changed = false;

  for (const item of batch.items || []) {
    let emp = null;
    if (item.employeeId) {
      emp = employees.find((e) => e.id === item.employeeId);
    }
    if (!emp && item.cuil) {
      emp = employees.find((e) => normalizeCuil(e.cuil) === normalizeCuil(item.cuil));
    }
    if (!emp && item.legajo) {
      emp = employees.find((e) => String(e.legajo).trim() === String(item.legajo).trim());
    }
    if (emp) {
      if (item.employeeId !== emp.id) {
        item.employeeId = emp.id;
        changed = true;
      }
      if ((emp.telefono || '') !== (item.telefono || '')) {
        item.telefono = emp.telefono || '';
        changed = true;
      }
    }
  }

  if (changed) saveBatch(batch);
  return batch;
}

// ==================== CONFIG ====================

app.get('/api/config', (_req, res) => {
  res.json({
    config: getConfig(),
    hasSignature: fs.existsSync(SIGNATURE_FILE)
  });
});

app.put('/api/config', (req, res) => {
  try {
    const updated = saveConfig(req.body || {});
    res.json({ config: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==================== SIGNATURE ====================

app.get('/api/signature/raw', (_req, res) => {
  if (!fs.existsSync(SIGNATURE_FILE)) {
    return res.status(404).json({ error: 'No hay firma cargada' });
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(SIGNATURE_FILE);
});

app.get('/api/signature/processed', (req, res) => {
  try {
    const config = getConfig();
    const removeWhiteBg =
      req.query.removeWhiteBg !== undefined
        ? req.query.removeWhiteBg === 'true'
        : config.signature.removeWhiteBg;
    const whiteThreshold =
      req.query.whiteThreshold !== undefined
        ? Number(req.query.whiteThreshold)
        : config.signature.whiteThreshold;

    const pngBuffer = prepareSignaturePng(SIGNATURE_FILE, {
      removeWhiteBg,
      whiteThreshold
    });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pngBuffer);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/signature/upload', uploadMemory.single('signature'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No se recibió ningún archivo de imagen.' });
    }
    // Check PNG signature bytes
    const buf = req.file.buffer;
    const isPng =
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47;
    if (!isPng) {
      return res
        .status(400)
        .json({ error: 'Por favor subí la firma en formato PNG (archivo .png).' });
    }
    fs.writeFileSync(SIGNATURE_FILE, buf);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/signature', (_req, res) => {
  try {
    if (fs.existsSync(SIGNATURE_FILE)) {
      fs.rmSync(SIGNATURE_FILE, { force: true });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== EMPLOYEES ====================

app.get('/api/employees', (_req, res) => {
  const list = getEmployees().sort((a, b) => {
    const na = Number(a.legajo) || 999999;
    const nb = Number(b.legajo) || 999999;
    if (na !== nb) return na - nb;
    return (a.nombre || '').localeCompare(b.nombre || '');
  });
  res.json({ employees: list });
});

app.post('/api/employees', (req, res) => {
  const { legajo = '', nombre = '', cuil = '', telefono = '' } = req.body || {};
  if (!nombre.trim()) {
    return res.status(400).json({ error: 'El Nombre y Apellido es obligatorio.' });
  }
  const employees = getEmployees();
  const emp = {
    id: `emp-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    legajo: String(legajo).trim(),
    nombre: String(nombre).trim().toUpperCase(),
    cuil: String(cuil).trim(),
    telefono: String(telefono).trim(),
    activo: true
  };
  employees.push(emp);
  saveEmployees(employees);
  res.json({ employee: emp });
});

app.put('/api/employees/:id', (req, res) => {
  const employees = getEmployees();
  const idx = employees.findIndex((e) => e.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Empleado no encontrado.' });
  }
  const current = employees[idx];
  const next = {
    ...current,
    legajo: req.body.legajo !== undefined ? String(req.body.legajo).trim() : current.legajo,
    nombre:
      req.body.nombre !== undefined
        ? String(req.body.nombre).trim().toUpperCase()
        : current.nombre,
    cuil: req.body.cuil !== undefined ? String(req.body.cuil).trim() : current.cuil,
    telefono:
      req.body.telefono !== undefined ? String(req.body.telefono).trim() : current.telefono,
    activo: req.body.activo !== undefined ? Boolean(req.body.activo) : current.activo
  };
  employees[idx] = next;
  saveEmployees(employees);
  res.json({ employee: next });
});

app.delete('/api/employees', (_req, res) => {
  saveEmployees([]);
  res.json({ ok: true });
});

app.delete('/api/employees/:id', (req, res) => {
  const employees = getEmployees();
  const filtered = employees.filter((e) => e.id !== req.params.id);
  saveEmployees(filtered);
  res.json({ ok: true });
});

app.get('/api/employees/template.xlsx', (_req, res) => {
  const employees = getEmployees().sort((a, b) => (Number(a.legajo) || 9999) - (Number(b.legajo) || 9999));
  const rows =
    employees.length > 0
      ? employees.map((e) => ({
          'Nombre y Apellido': e.nombre,
          'CUIT / CUIL': e.cuil || '',
          Telefono: e.telefono || '',
          Legajo: e.legajo || ''
        }))
      : [
          {
            'Nombre y Apellido': 'EJEMPLO: PEREZ JUAN CARLOS',
            'CUIT / CUIL': '20-12345678-9',
            Telefono: '11 5555-4444',
            Legajo: '1'
          }
        ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [{ wch: 34 }, { wch: 18 }, { wch: 22 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Empleados');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader(
    'Content-Disposition',
    'attachment; filename="Plantilla_Empleados.xlsx"'
  );
  res.send(buf);
});

app.post('/api/employees/import', uploadMemory.single('file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No se recibió ningún archivo Excel o CSV.' });
    }
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const firstSheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(firstSheet, { defval: '' });

    const employees = getEmployees();
    let updatedCount = 0;
    let addedCount = 0;

    for (const row of rows) {
      const keys = Object.keys(row);
      const findVal = (regex) => {
        const k = keys.find((key) => regex.test(key));
        return k ? String(row[k] ?? '').trim() : '';
      };

      // Support single "Nombre y Apellido" column OR separate "Apellido" + "Nombre" columns
      let nombre = findVal(/nombre\s*y\s*apellido|apellido\s*y\s*nombre|nombre\s*completo|empleado/i);
      if (!nombre) {
        const soloApellido = findVal(/^apellido/i);
        const soloNombre = findVal(/^nombre/i);
        if (soloApellido && soloNombre) {
          nombre = `${soloApellido} ${soloNombre}`.trim();
        } else {
          nombre = soloApellido || soloNombre || findVal(/apellido|nombre/i);
        }
      }

      if (/^EJEMPLO\s*:/i.test(nombre)) continue;

      let cuil = findVal(/cuil|cuit|ciut/i);
      const cuilDigits = normalizeCuil(cuil);
      if (cuilDigits.length === 11) {
        cuil = `${cuilDigits.slice(0, 2)}-${cuilDigits.slice(2, 10)}-${cuilDigits.slice(10)}`;
      }

      const legajo = findVal(/legajo|leg\b|nro|n°/i);
      const telefono = findVal(/tel[eé]fono|tel\b|whats|cel|movil|m[oó]vil|phone/i);

      if (!cuil && !legajo && !nombre) continue;

      let existing = null;
      if (cuilDigits) {
        existing = employees.find((e) => normalizeCuil(e.cuil) === cuilDigits);
      }
      if (!existing && legajo) {
        existing = employees.find((e) => e.legajo && String(e.legajo).trim() === legajo);
      }
      if (!existing && nombre) {
        existing = employees.find((e) => normalizeName(e.nombre) === normalizeName(nombre));
      }

      if (existing) {
        if (telefono) existing.telefono = telefono;
        if (cuil) existing.cuil = cuil;
        if (legajo && !existing.legajo) existing.legajo = legajo;
        if (nombre && !existing.nombre) existing.nombre = nombre.toUpperCase();
        updatedCount++;
      } else if (nombre) {
        employees.push({
          id: `emp-${legajo || Date.now()}-${Math.floor(Math.random() * 1000)}`,
          legajo,
          nombre: nombre.toUpperCase(),
          cuil,
          telefono,
          activo: true
        });
        addedCount++;
      }
    }

    saveEmployees(employees);
    res.json({ ok: true, updatedCount, addedCount, total: employees.length });
  } catch (err) {
    res.status(400).json({ error: `Error leyendo el archivo: ${err.message}` });
  }
});

// ==================== BATCHES & PDF PROCESSING ====================

app.get('/api/batches', (_req, res) => {
  res.json({ batches: listBatches() });
});

app.get('/api/batches/:id', (req, res) => {
  const batch = syncBatchWithEmployees(getBatch(req.params.id));
  if (!batch) return res.status(404).json({ error: 'Lote no encontrado.' });
  res.json({
    batch,
    activeJob: activeJobs.get(batch.id) || null
  });
});

app.post('/api/batches/process', uploadPdf.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Subí un archivo PDF con los recibos.' });
    }
    const batch = await processPayrollPdf({
      sourcePdfPath: req.file.path,
      originalFilename: req.file.originalname
    });
    res.json({ batch });
  } catch (err) {
    console.error('Error procesando PDF:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/batches/:id/regenerate', async (req, res) => {
  try {
    const existing = getBatch(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Lote no encontrado.' });
    if (!existing.sourcePdfPath || !fs.existsSync(existing.sourcePdfPath)) {
      return res.status(400).json({ error: 'No se encontró el PDF original para regenerar.' });
    }
    if (req.body && req.body.signature) {
      saveConfig({ signature: req.body.signature });
    }
    if (req.body && req.body.filenamePattern) {
      saveConfig({ filenamePattern: req.body.filenamePattern });
    }
    const batch = await processPayrollPdf({
      sourcePdfPath: existing.sourcePdfPath,
      originalFilename: existing.originalFilename,
      existingBatchId: existing.id
    });
    res.json({ batch });
  } catch (err) {
    console.error('Error regenerando PDFs:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/batches/:id/calibration-info', async (req, res) => {
  try {
    const batch = getBatch(req.params.id);
    if (!batch || !fs.existsSync(batch.sourcePdfPath)) {
      return res.status(404).json({ error: 'Lote o PDF original no encontrado.' });
    }
    const page = Number(req.query.page) || 1;
    const info = await getUnsignedPageInfo(batch.sourcePdfPath, page);
    res.json({
      pageNumber: info.pageNumber,
      width: info.width,
      height: info.height,
      anchor: info.anchor
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/batches/:id/unsigned-page', async (req, res) => {
  try {
    const batch = getBatch(req.params.id);
    if (!batch || !fs.existsSync(batch.sourcePdfPath)) {
      return res.status(404).json({ error: 'Lote o PDF original no encontrado.' });
    }
    const page = Number(req.query.page) || 1;
    const info = await getUnsignedPageInfo(batch.sourcePdfPath, page);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.send(info.pdfBuffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/batches/:id/preview', async (req, res) => {
  try {
    const batch = getBatch(req.params.id);
    if (!batch || !fs.existsSync(batch.sourcePdfPath)) {
      return res.status(404).json({ error: 'Lote o PDF original no encontrado.' });
    }
    const page = Number(req.query.page) || 1;
    const override = {};
    if (req.query.offsetX !== undefined) override.offsetX = Number(req.query.offsetX);
    if (req.query.offsetY !== undefined) override.offsetY = Number(req.query.offsetY);
    if (req.query.width !== undefined) override.width = Number(req.query.width);
    if (req.query.opacity !== undefined) override.opacity = Number(req.query.opacity);
    if (req.query.removeWhiteBg !== undefined) {
      override.removeWhiteBg = req.query.removeWhiteBg === 'true';
    }
    if (req.query.whiteThreshold !== undefined) {
      override.whiteThreshold = Number(req.query.whiteThreshold);
    }

    const buf = await generatePreviewPdfBuffer(batch.sourcePdfPath, page, override);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="vista-previa.pdf"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/batches/:id/items/:itemId/pdf', (req, res) => {
  const batch = getBatch(req.params.id);
  if (!batch) return res.status(404).json({ error: 'Lote no encontrado.' });
  const item = batch.items.find((i) => i.id === req.params.itemId);
  if (!item || !fs.existsSync(item.filePath)) {
    return res.status(404).json({ error: 'Archivo PDF firmado no encontrado.' });
  }
  const disposition = req.query.download === '1' ? 'attachment' : 'inline';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename*=UTF-8''${encodeURIComponent(item.filename)}`
  );
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(item.filePath);
});

app.get('/api/batches/:id/zip', async (req, res) => {
  try {
    const batch = getBatch(req.params.id);
    if (!batch) return res.status(404).json({ error: 'Lote no encontrado.' });

    const zip = new JSZip();
    for (const item of batch.items) {
      if (fs.existsSync(item.filePath)) {
        zip.file(item.filename, fs.readFileSync(item.filePath));
      }
    }
    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const zipName = `Recibos_${(batch.periodo || batch.id).replace(/[^a-zA-Z0-9_-]+/g, '_')}.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`
    );
    res.send(zipBuffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/batches/:id/open-folder', (req, res) => {
  const batch = getBatch(req.params.id);
  if (!batch || !batch.outputDir || !fs.existsSync(batch.outputDir)) {
    return res.status(404).json({ error: 'Carpeta de salida no encontrada.' });
  }
  execFile('explorer.exe', [batch.outputDir], (err) => {
    if (err) {
      // explorer.exe often returns exit code 1 even on success on Windows
    }
  });
  res.json({ ok: true, outputDir: batch.outputDir });
});

// ==================== WHATSAPP (QR + CLOUD API UNIFICADO) ====================

function getActiveProvider(waConfig) {
  return waConfig?.provider === 'cloud_api' ? 'cloud_api' : 'qr';
}

function getNextDelayMs(waConfig) {
  if (getActiveProvider(waConfig) === 'qr') {
    const min = Math.max(2000, Number(waConfig.qrMinDelayMs) || 5000);
    const max = Math.max(min, Number(waConfig.qrMaxDelayMs) || 10000);
    return Math.floor(min + Math.random() * (max - min + 1));
  }
  return Math.max(300, Number(waConfig.delayMs) || 1200);
}

async function dispatchReceipt(params) {
  const provider = getActiveProvider(params.waConfig);
  if (provider === 'qr') {
    return sendReceiptViaQr(params);
  }
  return sendReceiptViaWhatsApp(params);
}

// --- WhatsApp Web QR endpoints ---
app.get('/api/whatsapp/qr/status', (_req, res) => {
  res.json(getQrStatus());
});

app.post('/api/whatsapp/qr/start', async (_req, res) => {
  try {
    const status = await startWhatsAppQr();
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/whatsapp/qr/stop', async (_req, res) => {
  const status = await stopWhatsAppQr({ clearSession: false });
  res.json(status);
});

app.post('/api/whatsapp/qr/logout', async (_req, res) => {
  const status = await stopWhatsAppQr({ clearSession: true });
  res.json(status);
});

// --- Meta Cloud API endpoints ---
app.post('/api/whatsapp/test-connection', async (req, res) => {
  try {
    const saved = getConfig().whatsapp;
    const waConfig = { ...saved, ...(req.body || {}) };
    const result = await testWhatsAppConnection(waConfig);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/whatsapp/test-send', async (req, res) => {
  try {
    const { batchId, itemId, testPhone } = req.body || {};
    if (!testPhone) {
      return res.status(400).json({ error: 'Ingresá un número de teléfono de prueba.' });
    }
    const batch = getBatch(batchId);
    if (!batch) {
      return res.status(404).json({ error: 'Primero procesá un PDF de recibos para tener un archivo de prueba.' });
    }
    const item = itemId
      ? batch.items.find((i) => i.id === itemId)
      : batch.items[0];
    if (!item) {
      return res.status(404).json({ error: 'No se encontró el recibo para la prueba.' });
    }
    const waConfig = getConfig().whatsapp;
    const result = await dispatchReceipt({
      pdfPath: item.filePath,
      filename: item.filename,
      telefono: testPhone,
      nombre: item.nombre,
      periodo: item.periodo,
      waConfig
    });
    res.json({ ok: true, provider: getActiveProvider(waConfig), result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/batches/:id/send', async (req, res) => {
  const batch = syncBatchWithEmployees(getBatch(req.params.id));
  if (!batch) return res.status(404).json({ error: 'Lote no encontrado.' });

  const existingJob = activeJobs.get(batch.id);
  if (existingJob && existingJob.running) {
    return res.status(409).json({ error: 'Ya hay un envío en curso para este lote.' });
  }

  const waConfig = getConfig().whatsapp;
  const provider = getActiveProvider(waConfig);

  if (provider === 'qr') {
    const qr = getQrStatus();
    if (qr.status !== 'ready') {
      return res.status(400).json({
        error: 'WhatsApp por Código QR no está conectado. Entrá a "4. Config. WhatsApp" y escaneá el QR desde tu celular.'
      });
    }
  } else if (!waConfig.phoneNumberId || !waConfig.accessToken) {
    return res.status(400).json({
      error: 'Primero configurá tu Phone Number ID y Access Token en la pestaña "4. Config. WhatsApp".'
    });
  }

  const requestedIds = Array.isArray(req.body?.itemIds) ? req.body.itemIds : null;
  const targets = batch.items.filter((item) => {
    if (requestedIds && !requestedIds.includes(item.id)) return false;
    if (!requestedIds && item.status === 'sent') return false;
    return Boolean(normalizePhone(item.telefono, waConfig.defaultCountryCode));
  });

  if (targets.length === 0) {
    return res.status(400).json({
      error: 'No hay recibos seleccionados con teléfono válido para enviar.'
    });
  }

  const job = {
    batchId: batch.id,
    provider,
    running: true,
    cancelled: false,
    total: targets.length,
    processed: 0,
    sent: 0,
    failed: 0,
    currentEmployee: '',
    startedAt: new Date().toISOString(),
    finishedAt: null
  };
  activeJobs.set(batch.id, job);

  // Return immediately and run dispatch loop asynchronously
  res.json({ ok: true, job });

  (async () => {
    for (let i = 0; i < targets.length; i++) {
      if (job.cancelled) break;

      const latestBatch = getBatch(batch.id);
      const item = latestBatch.items.find((it) => it.id === targets[i].id);
      if (!item) continue;

      job.currentEmployee = item.nombre;

      try {
        const result = await dispatchReceipt({
          pdfPath: item.filePath,
          filename: item.filename,
          telefono: item.telefono,
          nombre: item.nombre,
          periodo: item.periodo,
          waConfig
        });
        item.status = 'sent';
        item.messageId = result.messageId;
        item.sentAt = new Date().toISOString();
        item.sentVia = provider;
        item.errorMessage = null;
        job.sent++;
      } catch (err) {
        item.status = 'error';
        item.errorMessage = err.message;
        job.failed++;
      }

      job.processed++;
      latestBatch.updatedAt = new Date().toISOString();
      saveBatch(latestBatch);

      if (i < targets.length - 1 && !job.cancelled) {
        await sleep(getNextDelayMs(waConfig));
      }
    }

    job.running = false;
    job.currentEmployee = '';
    job.finishedAt = new Date().toISOString();
  })();
});

app.get('/api/batches/:id/send-status', (req, res) => {
  const batch = syncBatchWithEmployees(getBatch(req.params.id));
  if (!batch) return res.status(404).json({ error: 'Lote no encontrado.' });
  res.json({
    job: activeJobs.get(batch.id) || null,
    batch
  });
});

app.post('/api/batches/:id/send-stop', (req, res) => {
  const job = activeJobs.get(req.params.id);
  if (job && job.running) {
    job.cancelled = true;
  }
  res.json({ ok: true });
});

app.post('/api/system/shutdown', (_req, res) => {
  res.json({ ok: true });
  setTimeout(async () => {
    await stopServer();
    process.exit(0);
  }, 300);
});

let httpServer = null;

function listenOnPort(port) {
  return new Promise((resolve, reject) => {
    const srv = app.listen(port, '127.0.0.1', () => resolve(srv));
    srv.once('error', (err) => reject(err));
  });
}

export async function startServer(preferredPort = PORT) {
  if (httpServer) {
    return { server: httpServer, port: httpServer.address().port };
  }

  try {
    httpServer = await listenOnPort(preferredPort);
  } catch (err) {
    if (err.code === 'EADDRINUSE' && preferredPort !== 0) {
      // Automatically pick any free local port so desktop .exe never fails with EADDRINUSE
      httpServer = await listenOnPort(0);
    } else {
      throw err;
    }
  }

  const activePort = httpServer.address().port;
  console.log(`\n=============================================================`);
  console.log(`  Gestor de Recibos de Sueldo — Firma y Envío por WhatsApp`);
  console.log(`  Servidor activo en: http://localhost:${activePort}`);
  console.log(`=============================================================\n`);

  // Auto-connect WhatsApp QR in background if a saved session already exists
  setTimeout(() => {
    try {
      const waConfig = getConfig().whatsapp;
      if (getActiveProvider(waConfig) === 'qr' && getQrStatus().hasSavedSession) {
        console.log('[WhatsApp QR] Sesión guardada detectada — reconectando automáticamente en segundo plano...');
        startWhatsAppQr().catch((err) => {
          console.error('[WhatsApp QR] Error en auto-conexión:', err?.message || err);
        });
      }
    } catch (err) {
      console.error('[WhatsApp QR] Error verificando auto-conexión:', err?.message || err);
    }
  }, 500);

  return { server: httpServer, port: activePort };
}

export async function stopServer() {
  try {
    await stopWhatsAppQr({ clearSession: false });
  } catch {
    // Ignore cleanup errors
  }
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(() => resolve()));
    httpServer = null;
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  startServer(PORT).catch((err) => {
    console.error('Error iniciando servidor:', err);
    process.exit(1);
  });

  const shutdown = async () => {
    await stopServer();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
