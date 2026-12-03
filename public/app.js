const state = {
  config: null,
  employees: [],
  batches: [],
  currentBatch: null,
  selectedIds: new Set(),
  pollTimer: null,
  qrStatus: null,
  qrPollTimer: null
};

const $ = (id) => document.getElementById(id);

function toast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('toastContainer').appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const AVATAR_COLORS = [
  'linear-gradient(135deg,#2563eb,#38bdf8)',
  'linear-gradient(135deg,#7c3aed,#a855f7)',
  'linear-gradient(135deg,#0891b2,#22d3ee)',
  'linear-gradient(135deg,#059669,#34d399)',
  'linear-gradient(135deg,#d97706,#fbbf24)',
  'linear-gradient(135deg,#db2777,#f472b6)',
  'linear-gradient(135deg,#4f46e5,#818cf8)'
];

function getInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function getAvatarBg(name) {
  let hash = 0;
  const s = String(name || '');
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

async function api(url, opts = {}) {
  const resp = await fetch(url, opts);
  const contentType = resp.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || `Error HTTP ${resp.status}`);
    return data;
  }
  if (!resp.ok) throw new Error(`Error HTTP ${resp.status}`);
  return resp;
}

// ==================== TABS ====================

function switchTab(tabName) {
  document.querySelectorAll('#mainTabs .tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
}

document.querySelectorAll('#mainTabs .tab[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

$('btnShutdownApp').addEventListener('click', async () => {
  if (!confirm('¿Cerrar la aplicación y detener el servidor en segundo plano?')) return;
  try {
    await api('/api/system/shutdown', { method: 'POST' });
  } catch {
    // Ignore connection close
  }
  document.body.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px;color:#f8fafc;font-family:Segoe UI,sans-serif"><div><h2 style="margin:0 0 8px">Aplicación cerrada ✓</h2><p style="color:#94a3b8;margin:0">El servidor en segundo plano se detuvo correctamente. Ya podés cerrar esta ventana.</p></div></div>';
  setTimeout(() => window.close(), 400);
});

// ==================== INIT ====================

async function init() {
  try {
    await Promise.all([loadConfig(), loadEmployees(), loadBatches(), refreshQrStatus()]);
    if (state.batches.length > 0) {
      await loadBatchDetail(state.batches[0].id);
    }
    updateActiveChannelPill();
  } catch (err) {
    toast(`Error inicializando: ${err.message}`, 'err');
  }
}

function applyCompanyBranding(name) {
  const clean = String(name || '').trim() || 'Gestor de Recibos';
  $('brandTitle').textContent = clean;
  $('brandBadge').textContent = getInitials(clean);
  document.title = `${clean} — Recibos de Sueldo`;
}

async function loadConfig() {
  const { config, hasSignature } = await api('/api/config');
  state.config = config;
  state.hasSignature = Boolean(hasSignature);

  applyCompanyBranding(config.companyName);
  $('inpCompanyName').value = config.companyName || '';

  // Calibration sliders
  $('rngOffsetX').value = config.signature.offsetX;
  $('valOffsetX').textContent = config.signature.offsetX;
  $('rngOffsetY').value = config.signature.offsetY;
  $('valOffsetY').textContent = config.signature.offsetY;
  $('rngWidth').value = config.signature.width;
  $('valWidth').textContent = config.signature.width;
  const opPct = Math.round((config.signature.opacity ?? 1) * 100);
  $('rngOpacity').value = opPct;
  $('valOpacity').textContent = `${opPct}%`;

  // Signature tab
  $('chkRemoveWhite').checked = Boolean(config.signature.removeWhiteBg);
  $('rngThreshold').value = config.signature.whiteThreshold ?? 246;
  $('valThreshold').textContent = config.signature.whiteThreshold ?? 246;
  $('inpFilenamePattern').value = config.filenamePattern || '{NOMBRE} - {PERIODO}';
  refreshSignatureImg();

  // WhatsApp tab (QR + Cloud API)
  const wa = config.whatsapp || {};
  const provider = wa.provider === 'cloud_api' ? 'cloud_api' : 'qr';
  const defaultCaption =
    wa.captionTemplate || 'Hola {NOMBRE}, te enviamos tu recibo de sueldo correspondiente a {PERIODO}.';

  // QR panel fields
  $('qrCaptionTemplate').value = defaultCaption;
  $('qrMinDelaySec').value = Math.round((wa.qrMinDelayMs || 5000) / 1000);
  $('qrMaxDelaySec').value = Math.round((wa.qrMaxDelayMs || 10000) / 1000);
  $('qrCountryCode').value = wa.defaultCountryCode || '549';

  // Cloud API panel fields
  $('waPhoneNumberId').value = wa.phoneNumberId || '';
  $('waAccessToken').value = wa.accessToken || '';
  $('waApiVersion').value = wa.apiVersion || 'v22.0';
  $('waCountryCode').value = wa.defaultCountryCode || '549';
  $('waSendMode').value = wa.sendMode || 'template';
  $('waTemplateName').value = wa.templateName || 'envio_recibo_sueldo';
  $('waLanguageCode').value = wa.languageCode || 'es_AR';
  $('waTemplateBodyMode').value = wa.templateBodyMode || 'name_and_period';
  $('waCaptionTemplate').value = defaultCaption;
  $('waDelayMs').value = wa.delayMs || 1200;

  applyProviderUI(provider);
  toggleWaModeUI();
  updateActiveChannelPill();
}

function refreshSignatureImg() {
  const img = $('sigPreviewImg');
  const empty = $('sigEmptyState');
  const delBtn = $('btnDeleteSig');

  if (!state.hasSignature) {
    img.classList.add('hidden');
    img.removeAttribute('src');
    empty.classList.remove('hidden');
    delBtn.classList.add('hidden');
    return;
  }

  const remove = $('chkRemoveWhite').checked;
  const thresh = $('rngThreshold').value;
  const url = `/api/signature/processed?removeWhiteBg=${remove}&whiteThreshold=${thresh}&t=${Date.now()}`;
  img.src = url;
  img.classList.remove('hidden');
  empty.classList.add('hidden');
  delBtn.classList.remove('hidden');

  if ($('calibSigOverlay')) {
    $('calibSigOverlay').src = url;
  }
}

// ==================== BATCHES & PDF UPLOAD ====================

async function loadBatches() {
  const { batches } = await api('/api/batches');
  state.batches = batches;
  const sel = $('batchSelect');
  const currentId = state.currentBatch?.id || '';
  sel.innerHTML = '<option value="">— Seleccionar lote anterior —</option>';
  for (const b of batches) {
    const opt = document.createElement('option');
    opt.value = b.id;
    const fecha = new Date(b.createdAt).toLocaleDateString('es-AR');
    opt.textContent = `${b.periodo} (${b.total} recibos, ${b.sent} env.) — ${fecha}`;
    if (b.id === currentId) opt.selected = true;
    sel.appendChild(opt);
  }
}

async function loadBatchDetail(batchId) {
  if (!batchId) return;
  const { batch, activeJob } = await api(`/api/batches/${batchId}`);
  state.currentBatch = batch;
  $('batchSelect').value = batch.id;

  // Auto-select unsent items with phone by default
  state.selectedIds.clear();
  for (const item of batch.items) {
    if (item.status !== 'sent' && item.telefono && item.telefono.trim()) {
      state.selectedIds.add(item.id);
    }
  }

  $('calibrationCard').classList.remove('hidden');
  $('batchResultCard').classList.remove('hidden');

  renderBatch();
  updateCalibrationPreview();

  if (activeJob && activeJob.running) {
    startSendPolling(batch.id);
  }
}

function renderBatch() {
  const batch = state.currentBatch;
  if (!batch) return;

  $('batchTitle').textContent = `Recibos: ${batch.periodo}`;
  $('batchSubtitle').textContent = `Archivo original: ${batch.originalFilename} • Carpeta local: ${batch.outputDir}`;

  const total = batch.items.length;
  const sent = batch.items.filter((i) => i.status === 'sent').length;
  const err = batch.items.filter((i) => i.status === 'error').length;
  const noPhone = batch.items.filter((i) => !i.telefono || !i.telefono.trim()).length;
  const ready = batch.items.filter((i) => i.status !== 'sent' && i.telefono && i.telefono.trim()).length;

  $('kpiTotal').textContent = total;
  $('kpiReady').textContent = ready;
  $('kpiNoPhone').textContent = noPhone;
  $('kpiSent').textContent = sent;
  $('kpiErr').textContent = err;

  // Update Aurora live conic progress ring
  const ring = $('auroraRing');
  if (ring && total > 0) {
    const pSent = (sent / total) * 100;
    const pReady = pSent + (ready / total) * 100;
    const pNoPhone = pReady + (noPhone / total) * 100;
    ring.style.background = `conic-gradient(#34d399 0% ${pSent.toFixed(1)}%, #38bdf8 ${pSent.toFixed(1)}% ${pReady.toFixed(1)}%, #fbbf24 ${pReady.toFixed(1)}% ${pNoPhone.toFixed(1)}%, #f87171 ${pNoPhone.toFixed(1)}% 100%)`;
  }

  const query = $('batchSearch').value.trim().toLowerCase();
  const tbody = $('batchTableBody');
  tbody.innerHTML = '';

  const filtered = batch.items.filter((item) => {
    if (!query) return true;
    return (
      (item.nombre || '').toLowerCase().includes(query) ||
      (item.legajo || '').toLowerCase().includes(query) ||
      (item.cuil || '').toLowerCase().includes(query)
    );
  });

  for (const item of filtered) {
    const tr = document.createElement('tr');
    const hasPhone = Boolean(item.telefono && item.telefono.trim());
    const checked = state.selectedIds.has(item.id);

    let statusBadge = '';
    if (item.status === 'sent') {
      statusBadge = `<span class="badge badge-ok">Enviado ✓</span>`;
    } else if (item.status === 'error') {
      statusBadge = `<span class="badge badge-err">Error</span><div class="err-detail">${escapeHtml(item.errorMessage || '')}</div>`;
    } else if (!hasPhone) {
      statusBadge = `<span class="badge badge-warn">Sin teléfono</span>`;
    } else {
      statusBadge = `<span class="badge badge-info">Listo</span>`;
    }

    tr.innerHTML = `
      <td><input type="checkbox" class="item-chk" data-id="${item.id}" ${checked ? 'checked' : ''} /></td>
      <td>${item.pageNumber}</td>
      <td><strong>${escapeHtml(item.legajo || '—')}</strong></td>
      <td>
        <div class="emp-cell">
          <span class="avatar" style="background:${getAvatarBg(item.nombre)}">${escapeHtml(getInitials(item.nombre))}</span>
          <div>
            <div class="emp-name">${escapeHtml(item.nombre)}</div>
            <div class="emp-cuil">CUIL: ${escapeHtml(item.cuil || '—')}</div>
          </div>
        </div>
      </td>
      <td>${escapeHtml(item.sueldoNeto || '—')}</td>
      <td><div class="file-chip">${escapeHtml(item.filename)}</div></td>
      <td>
        <div class="phone-inline">
          <input type="text" class="inline-phone-input ${hasPhone ? '' : 'missing'}" data-emp-id="${escapeHtml(item.employeeId || '')}" data-item-id="${item.id}" value="${escapeHtml(item.telefono || '')}" placeholder="Ej: 11 5555-4444" />
          <button class="btn btn-sm btn-secondary btn-save-phone" data-emp-id="${escapeHtml(item.employeeId || '')}" data-item-id="${item.id}" title="Guardar teléfono">💾</button>
        </div>
      </td>
      <td>${statusBadge}</td>
      <td>
        <div class="row-actions">
          <button class="btn btn-sm btn-secondary btn-view-pdf" data-id="${item.id}" data-name="${escapeHtml(item.filename)}">Ver PDF</button>
          <a class="btn btn-sm btn-secondary" href="/api/batches/${batch.id}/items/${item.id}/pdf?download=1" download>⬇</a>
          <button class="btn btn-sm btn-success btn-send-one" data-id="${item.id}" ${!hasPhone ? 'disabled' : ''}>Enviar</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  }

  // Bind table events
  tbody.querySelectorAll('.item-chk').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (chk.checked) state.selectedIds.add(chk.dataset.id);
      else state.selectedIds.delete(chk.dataset.id);
    });
  });

  tbody.querySelectorAll('.btn-view-pdf').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('pdfModalTitle').textContent = btn.dataset.name;
      $('pdfModalFrame').src = `/api/batches/${batch.id}/items/${btn.dataset.id}/pdf?t=${Date.now()}`;
      $('pdfModal').classList.remove('hidden');
    });
  });

  tbody.querySelectorAll('.btn-save-phone').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const empId = btn.dataset.empId;
      const input = tbody.querySelector(`.inline-phone-input[data-item-id="${btn.dataset.itemId}"]`);
      if (!empId) {
        toast('Este empleado no tiene ID en el padrón. Agregalo desde "Padrón de Empleados".', 'err');
        return;
      }
      try {
        await api(`/api/employees/${empId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ telefono: input.value })
        });
        toast('Teléfono guardado en el padrón.', 'ok');
        await loadEmployees();
        await loadBatchDetail(batch.id);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });

  tbody.querySelectorAll('.btn-send-one').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const itemId = btn.dataset.id;
      const item = batch.items.find((i) => i.id === itemId);
      if (!confirm(`¿Enviar el recibo firmado a ${item.nombre} (${item.telefono}) por WhatsApp?`)) return;
      await triggerBatchSend([itemId]);
    });
  });
}

// Dropzone handlers
const dropzone = $('pdfDropzone');
const pdfInput = $('pdfFileInput');

$('btnPickPdf').addEventListener('click', (e) => {
  e.stopPropagation();
  pdfInput.click();
});
dropzone.addEventListener('click', () => pdfInput.click());
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  if (e.dataTransfer.files[0]) handlePdfUpload(e.dataTransfer.files[0]);
});
pdfInput.addEventListener('change', () => {
  if (pdfInput.files[0]) {
    handlePdfUpload(pdfInput.files[0]);
    pdfInput.value = '';
  }
});

async function handlePdfUpload(file) {
  if (!file.name.toLowerCase().endsWith('.pdf')) {
    toast('Por favor seleccioná un archivo PDF.', 'err');
    return;
  }
  $('processingBanner').classList.remove('hidden');
  try {
    const form = new FormData();
    form.append('pdf', file);
    const { batch } = await api('/api/batches/process', { method: 'POST', body: form });
    toast(`¡Listo! Se firmaron y separaron ${batch.items.length} recibos de ${batch.periodo}.`, 'ok');
    await loadEmployees();
    await loadBatches();
    await loadBatchDetail(batch.id);
  } catch (err) {
    toast(`Error procesando PDF: ${err.message}`, 'err');
  } finally {
    $('processingBanner').classList.add('hidden');
  }
}

$('batchSelect').addEventListener('change', () => {
  const id = $('batchSelect').value;
  if (id) loadBatchDetail(id);
});

$('batchSearch').addEventListener('input', () => renderBatch());

$('chkAllItems').addEventListener('change', (e) => {
  if (!state.currentBatch) return;
  if (e.target.checked) {
    for (const item of state.currentBatch.items) {
      if (item.telefono && item.telefono.trim()) state.selectedIds.add(item.id);
    }
  } else {
    state.selectedIds.clear();
  }
  renderBatch();
});

$('btnSelectPending').addEventListener('click', () => {
  if (!state.currentBatch) return;
  state.selectedIds.clear();
  for (const item of state.currentBatch.items) {
    if (item.status !== 'sent' && item.telefono && item.telefono.trim()) {
      state.selectedIds.add(item.id);
    }
  }
  renderBatch();
});

$('btnSelectNone').addEventListener('click', () => {
  state.selectedIds.clear();
  $('chkAllItems').checked = false;
  renderBatch();
});

// ==================== LIVE 60FPS SIGNATURE CALIBRATION ====================

let pdfjsModule = null;
const calibState = {
  batchId: null,
  pageWidth: 595,
  pageHeight: 842,
  anchor: { centerX: 494, y: 36 }
};

async function getPdfJs() {
  if (!pdfjsModule) {
    pdfjsModule = await import('/vendor/pdfjs/pdf.min.mjs');
    pdfjsModule.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
  }
  return pdfjsModule;
}

function getProcessedSigUrl() {
  const remove = $('chkRemoveWhite').checked;
  const thresh = $('rngThreshold').value;
  return `/api/signature/processed?removeWhiteBg=${remove}&whiteThreshold=${thresh}&t=${Date.now()}`;
}

function applyLiveSignatureOverlay() {
  const img = $('calibSigOverlay');
  if (!img || !calibState.pageWidth || !calibState.pageHeight) return;

  const offsetX = Number($('rngOffsetX').value) || 0;
  const offsetY = Number($('rngOffsetY').value) || 0;
  const sigWidthPt = Number($('rngWidth').value) || 76;
  const opacity = (Number($('rngOpacity').value) || 100) / 100;

  $('valOffsetX').textContent = offsetX;
  $('valOffsetY').textContent = offsetY;
  $('valWidth').textContent = sigWidthPt;
  $('valOpacity').textContent = `${Math.round(opacity * 100)}%`;

  // Exact same coordinate formula as pdfService.js (origin bottom-left in PDF points)
  const drawXPt = calibState.anchor.centerX - sigWidthPt / 2 + offsetX;
  const drawYPt = calibState.anchor.y + offsetY;

  img.style.left = `${(drawXPt / calibState.pageWidth) * 100}%`;
  img.style.bottom = `${(drawYPt / calibState.pageHeight) * 100}%`;
  img.style.width = `${(sigWidthPt / calibState.pageWidth) * 100}%`;
  img.style.height = 'auto';
  img.style.opacity = String(Math.max(0.1, Math.min(1, opacity)));
}

function scrollCalibToSignature(smooth = false) {
  const stage = $('calibLiveStage');
  if (!stage) return;
  stage.scrollTo({
    top: stage.scrollHeight,
    behavior: smooth ? 'smooth' : 'auto'
  });
}

async function updateCalibrationPreview(forceReloadPdf = false) {
  if (!state.currentBatch) return;

  const sigImg = $('calibSigOverlay');
  sigImg.src = getProcessedSigUrl();
  sigImg.onload = () => applyLiveSignatureOverlay();

  // Only re-render the underlying PDF canvas if switching to a different batch or forced
  if (calibState.batchId === state.currentBatch.id && !forceReloadPdf) {
    applyLiveSignatureOverlay();
    return;
  }

  $('calibLoading').classList.remove('hidden');
  $('calibCanvasWrap').classList.add('hidden');

  try {
    const info = await api(`/api/batches/${state.currentBatch.id}/calibration-info?page=1`);
    calibState.batchId = state.currentBatch.id;
    calibState.pageWidth = info.width;
    calibState.pageHeight = info.height;
    calibState.anchor = info.anchor;

    const pdfjs = await getPdfJs();
    const pdfResp = await fetch(`/api/batches/${state.currentBatch.id}/unsigned-page?page=1&t=${Date.now()}`);
    const pdfBytes = await pdfResp.arrayBuffer();
    const pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(pdfBytes) }).promise;
    const page = await pdfDoc.getPage(1);

    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = $('calibCanvas');
    const ctx = canvas.getContext('2d');
    canvas.width = viewport.width;
    canvas.height = viewport.height;

    await page.render({ canvasContext: ctx, viewport }).promise;
    await pdfDoc.destroy();

    $('calibLoading').classList.add('hidden');
    $('calibCanvasWrap').classList.remove('hidden');

    applyLiveSignatureOverlay();
    requestAnimationFrame(() => scrollCalibToSignature(false));
  } catch (err) {
    $('calibLoading').textContent = `Error cargando vista previa: ${err.message}`;
  }
}

// Live 60FPS updates as user moves ANY slider
['rngOffsetX', 'rngOffsetY', 'rngWidth', 'rngOpacity'].forEach((id) => {
  $(id).addEventListener('input', () => {
    applyLiveSignatureOverlay();
  });
});

// Direct mouse/pointer drag on the signature overlay
(() => {
  const sigImg = $('calibSigOverlay');
  let dragging = false;
  let startClientX = 0;
  let startClientY = 0;
  let startOffsetX = 0;
  let startOffsetY = 0;

  sigImg.addEventListener('pointerdown', (e) => {
    dragging = true;
    startClientX = e.clientX;
    startClientY = e.clientY;
    startOffsetX = Number($('rngOffsetX').value) || 0;
    startOffsetY = Number($('rngOffsetY').value) || 0;
    sigImg.classList.add('dragging');
    sigImg.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  sigImg.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const wrap = $('calibCanvasWrap');
    const rect = wrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const dxPt = ((e.clientX - startClientX) / rect.width) * calibState.pageWidth;
    const dyPt = -((e.clientY - startClientY) / rect.height) * calibState.pageHeight;

    const nextX = Math.max(-150, Math.min(150, Math.round(startOffsetX + dxPt)));
    const nextY = Math.max(-50, Math.min(100, Math.round(startOffsetY + dyPt)));

    $('rngOffsetX').value = nextX;
    $('rngOffsetY').value = nextY;
    applyLiveSignatureOverlay();
  });

  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    sigImg.classList.remove('dragging');
    try {
      sigImg.releasePointerCapture(e.pointerId);
    } catch {}
  };
  sigImg.addEventListener('pointerup', endDrag);
  sigImg.addEventListener('pointercancel', endDrag);
})();

$('btnFocusSigZone').addEventListener('click', () => scrollCalibToSignature(true));

$('btnResetSigPos').addEventListener('click', () => {
  $('rngOffsetX').value = 0;
  $('rngOffsetY').value = 4;
  $('rngWidth').value = 76;
  $('rngOpacity').value = 100;
  applyLiveSignatureOverlay();
});

$('btnRegenerateBatch').addEventListener('click', async () => {
  if (!state.currentBatch) return;
  const btn = $('btnRegenerateBatch');
  btn.disabled = true;
  btn.textContent = 'Regenerando los 27 PDFs...';
  try {
    const signature = {
      offsetX: Number($('rngOffsetX').value),
      offsetY: Number($('rngOffsetY').value),
      width: Number($('rngWidth').value),
      opacity: Number($('rngOpacity').value) / 100,
      removeWhiteBg: $('chkRemoveWhite').checked,
      whiteThreshold: Number($('rngThreshold').value)
    };
    const { batch } = await api(`/api/batches/${state.currentBatch.id}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature })
    });
    state.currentBatch = batch;
    renderBatch();
    toast('Posición guardada y todos los PDFs del lote fueron refirmados.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Guardar posición y refirmar los PDFs';
  }
});

// ==================== BATCH FOLDER / ZIP / SEND ====================

$('btnOpenFolder').addEventListener('click', async () => {
  if (!state.currentBatch) return;
  try {
    await api(`/api/batches/${state.currentBatch.id}/open-folder`, { method: 'POST' });
    toast('Abriendo carpeta en el Explorador de Windows...', 'info');
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('btnDownloadZip').addEventListener('click', () => {
  if (!state.currentBatch) return;
  window.location.href = `/api/batches/${state.currentBatch.id}/zip`;
});

$('activeChannelPill').addEventListener('click', () => switchTab('whatsapp'));

$('btnSendSelected').addEventListener('click', async () => {
  if (!state.currentBatch) return;
  const ids = Array.from(state.selectedIds);
  if (ids.length === 0) {
    toast('Seleccioná al menos un empleado con teléfono cargado.', 'err');
    return;
  }
  const provider = state.config?.whatsapp?.provider === 'cloud_api' ? 'cloud_api' : 'qr';
  const viaLabel =
    provider === 'qr'
      ? `WhatsApp Web vinculado (${state.qrStatus?.connectedNumber ? `+${state.qrStatus.connectedNumber}` : 'sin conectar'})`
      : 'Meta WhatsApp Business Cloud API';
  const ok = confirm(
    `Vas a enviar ${ids.length} recibo(s) de sueldo firmado(s) desde:\n${viaLabel}\n\n¿Confirmás el envío?`
  );
  if (!ok) return;
  await triggerBatchSend(ids);
});

async function triggerBatchSend(itemIds) {
  if (!state.currentBatch) return;
  try {
    await api(`/api/batches/${state.currentBatch.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemIds })
    });
    startSendPolling(state.currentBatch.id);
  } catch (err) {
    toast(err.message, 'err');
  }
}

function startSendPolling(batchId) {
  if (state.pollTimer) clearInterval(state.pollTimer);
  $('sendProgressBox').classList.remove('hidden');

  const poll = async () => {
    try {
      const { job, batch } = await api(`/api/batches/${batchId}/send-status`);
      state.currentBatch = batch;
      renderBatch();

      if (job) {
        const pct = job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0;
        $('sendProgressFill').style.width = `${pct}%`;
        $('sendProgressText').textContent = job.running
          ? `Enviando ${job.processed}/${job.total} (${job.currentEmployee || '...'}) — OK: ${job.sent} | Errores: ${job.failed}`
          : `Finalizado: ${job.sent} enviados correctamente, ${job.failed} con error.`;

        if (!job.running) {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
          await loadBatches();
          toast(
            `Envío finalizado: ${job.sent} enviados, ${job.failed} errores.`,
            job.failed > 0 ? 'err' : 'ok'
          );
          setTimeout(() => $('sendProgressBox').classList.add('hidden'), 6000);
        }
      } else {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        $('sendProgressBox').classList.add('hidden');
      }
    } catch {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  };

  poll();
  state.pollTimer = setInterval(poll, 1000);
}

$('btnStopSend').addEventListener('click', async () => {
  if (!state.currentBatch) return;
  await api(`/api/batches/${state.currentBatch.id}/send-stop`, { method: 'POST' });
  toast('Deteniendo el envío tras el mensaje actual...', 'info');
});

// ==================== EMPLOYEES TAB ====================

async function loadEmployees() {
  const { employees } = await api('/api/employees');
  state.employees = employees;
  $('empCountBadge').textContent = employees.length;
  renderEmployees();
}

function renderEmployees() {
  const query = $('empSearch').value.trim().toLowerCase();
  const tbody = $('empTableBody');
  tbody.innerHTML = '';

  const withPhone = state.employees.filter((e) => e.telefono && e.telefono.trim()).length;
  $('empStatsText').textContent = `${state.employees.length} empleados cargados • ${withPhone} con teléfono WhatsApp • ${state.employees.length - withPhone} pendientes`;

  const filtered = state.employees.filter((e) => {
    if (!query) return true;
    return (
      (e.nombre || '').toLowerCase().includes(query) ||
      (e.cuil || '').toLowerCase().includes(query) ||
      (e.legajo || '').toLowerCase().includes(query) ||
      (e.telefono || '').toLowerCase().includes(query)
    );
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align:center;padding:28px;color:#94a3b8">
          ${
            state.employees.length === 0
              ? 'Todavía no hay empleados cargados. Hacé clic en <strong>⬆ Importar Excel / CSV</strong> (columnas: Nombre y Apellido, CUIT/CUIL y Teléfono) o agregalos con <strong>+ Nuevo empleado</strong>.'
              : 'No se encontraron empleados que coincidan con la búsqueda.'
          }
        </td>
      </tr>
    `;
    return;
  }

  for (const emp of filtered) {
    const tr = document.createElement('tr');
    const hasPhone = Boolean(emp.telefono && emp.telefono.trim());
    tr.innerHTML = `
      <td><strong>${escapeHtml(emp.legajo || '—')}</strong></td>
      <td>
        <div class="emp-cell">
          <span class="avatar" style="background:${getAvatarBg(emp.nombre)}">${escapeHtml(getInitials(emp.nombre))}</span>
          <span class="emp-name">${escapeHtml(emp.nombre)}</span>
        </div>
      </td>
      <td>${escapeHtml(emp.cuil || '—')}</td>
      <td>
        <div class="phone-inline">
          <input type="text" class="emp-phone-input ${hasPhone ? '' : 'missing'}" data-id="${emp.id}" value="${escapeHtml(emp.telefono || '')}" placeholder="Ej: 11 5555-4444" />
          <button class="btn btn-sm btn-secondary btn-emp-save-phone" data-id="${emp.id}">Guardar</button>
        </div>
      </td>
      <td>
        <div class="row-actions">
          <button class="btn btn-sm btn-secondary btn-emp-edit" data-id="${emp.id}">Editar</button>
          <button class="btn btn-sm btn-danger btn-emp-del" data-id="${emp.id}">Borrar</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  }

  tbody.querySelectorAll('.btn-emp-save-phone').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const val = tbody.querySelector(`.emp-phone-input[data-id="${id}"]`).value;
      try {
        await api(`/api/employees/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ telefono: val })
        });
        toast('Teléfono actualizado.', 'ok');
        await loadEmployees();
        if (state.currentBatch) await loadBatchDetail(state.currentBatch.id);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });

  tbody.querySelectorAll('.btn-emp-edit').forEach((btn) => {
    btn.addEventListener('click', () => {
      const emp = state.employees.find((e) => e.id === btn.dataset.id);
      if (!emp) return;
      $('empModalTitle').textContent = 'Editar empleado';
      $('empEditId').value = emp.id;
      $('empEditLegajo').value = emp.legajo || '';
      $('empEditNombre').value = emp.nombre || '';
      $('empEditCuil').value = emp.cuil || '';
      $('empEditTelefono').value = emp.telefono || '';
      $('empModal').classList.remove('hidden');
    });
  });

  tbody.querySelectorAll('.btn-emp-del').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const emp = state.employees.find((e) => e.id === btn.dataset.id);
      if (!confirm(`¿Eliminar a ${emp?.nombre} del padrón?`)) return;
      await api(`/api/employees/${btn.dataset.id}`, { method: 'DELETE' });
      toast('Empleado eliminado.', 'info');
      await loadEmployees();
    });
  });
}

$('empSearch').addEventListener('input', renderEmployees);

$('btnNewEmployee').addEventListener('click', () => {
  $('empModalTitle').textContent = 'Nuevo empleado';
  $('empEditId').value = '';
  $('empEditLegajo').value = '';
  $('empEditNombre').value = '';
  $('empEditCuil').value = '';
  $('empEditTelefono').value = '';
  $('empModal').classList.remove('hidden');
});

$('btnSaveEmpModal').addEventListener('click', async () => {
  const id = $('empEditId').value;
  const payload = {
    legajo: $('empEditLegajo').value,
    nombre: $('empEditNombre').value,
    cuil: $('empEditCuil').value,
    telefono: $('empEditTelefono').value
  };
  try {
    if (id) {
      await api(`/api/employees/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      await api('/api/employees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }
    $('empModal').classList.add('hidden');
    toast('Empleado guardado.', 'ok');
    await loadEmployees();
    if (state.currentBatch) await loadBatchDetail(state.currentBatch.id);
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('empImportInput').addEventListener('change', async () => {
  const file = $('empImportInput').files[0];
  if (!file) return;
  try {
    const form = new FormData();
    form.append('file', file);
    const res = await api('/api/employees/import', { method: 'POST', body: form });
    toast(`Importación completa: ${res.updatedCount} actualizados, ${res.addedCount} nuevos.`, 'ok');
    await loadEmployees();
    if (state.currentBatch) await loadBatchDetail(state.currentBatch.id);
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    $('empImportInput').value = '';
  }
});

$('btnClearEmployees').addEventListener('click', async () => {
  if (state.employees.length === 0) {
    toast('El padrón ya está vacío.', 'info');
    return;
  }
  if (!confirm(`¿Seguro que querés borrar los ${state.employees.length} empleados del padrón?`)) return;
  try {
    await api('/api/employees', { method: 'DELETE' });
    toast('Padrón vaciado correctamente.', 'ok');
    await loadEmployees();
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ==================== SIGNATURE TAB ====================

$('chkRemoveWhite').addEventListener('change', refreshSignatureImg);
$('rngThreshold').addEventListener('input', () => {
  $('valThreshold').textContent = $('rngThreshold').value;
  refreshSignatureImg();
});

$('sigUploadInput').addEventListener('change', async () => {
  const file = $('sigUploadInput').files[0];
  if (!file) return;
  try {
    const form = new FormData();
    form.append('signature', file);
    await api('/api/signature/upload', { method: 'POST', body: form });
    state.hasSignature = true;
    refreshSignatureImg();
    toast('Imagen de firma guardada correctamente.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    $('sigUploadInput').value = '';
  }
});

$('btnDeleteSig').addEventListener('click', async () => {
  if (!confirm('¿Quitar la imagen de firma actual?')) return;
  try {
    await api('/api/signature', { method: 'DELETE' });
    state.hasSignature = false;
    refreshSignatureImg();
    toast('Firma eliminada.', 'info');
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('btnSaveSigConfig').addEventListener('click', async () => {
  try {
    const companyName = $('inpCompanyName').value.trim() || 'Gestor de Recibos';
    const { config } = await api('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName,
        filenamePattern: $('inpFilenamePattern').value,
        signature: {
          removeWhiteBg: $('chkRemoveWhite').checked,
          whiteThreshold: Number($('rngThreshold').value)
        }
      })
    });
    state.config = config;
    applyCompanyBranding(config.companyName);
    toast('Configuración de empresa y firma guardada.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ==================== WHATSAPP CONFIG TAB (QR + CLOUD API) ====================

function applyProviderUI(provider) {
  const isQr = provider !== 'cloud_api';
  $('btnProviderQr').classList.toggle('active', isQr);
  $('btnProviderCloud').classList.toggle('active', !isQr);
  $('badgeProviderQr').textContent = isQr ? 'Activo' : 'Disponible';
  $('badgeProviderQr').className = isQr ? 'badge badge-ok' : 'badge badge-info';
  $('badgeProviderCloud').textContent = !isQr ? 'Activo' : 'Disponible';
  $('badgeProviderCloud').className = !isQr ? 'badge badge-ok' : 'badge badge-info';
  $('panelWaQr').classList.toggle('hidden', !isQr);
  $('panelWaCloudApi').classList.toggle('hidden', isQr);
}

function updateActiveChannelPill() {
  const pill = $('activeChannelPill');
  if (!pill) return;
  const provider = state.config?.whatsapp?.provider === 'cloud_api' ? 'cloud_api' : 'qr';
  if (provider === 'qr') {
    if (state.qrStatus?.status === 'ready') {
      pill.className = 'channel-pill ok';
      pill.textContent = `🟢 WhatsApp QR: +${state.qrStatus.connectedNumber || 'Conectado'}`;
    } else if (state.qrStatus?.status === 'initializing' || state.qrStatus?.status === 'authenticated') {
      pill.className = 'channel-pill warn';
      pill.textContent = '🟡 WhatsApp QR: conectando en segundo plano...';
    } else if (state.qrStatus?.status === 'qr') {
      pill.className = 'channel-pill warn';
      pill.textContent = '🟡 WhatsApp QR: pendiente de escanear';
    } else {
      pill.className = 'channel-pill warn';
      pill.textContent = '🟠 WhatsApp QR: sin conectar (clic para vincular)';
    }
  } else {
    const configured = Boolean(
      state.config?.whatsapp?.phoneNumberId && state.config?.whatsapp?.accessToken
    );
    pill.className = configured ? 'channel-pill ok' : 'channel-pill warn';
    pill.textContent = configured
      ? '🟢 Meta Cloud API configurada'
      : '🟠 Meta Cloud API: faltan credenciales';
  }
}

async function selectProvider(provider) {
  try {
    const { config } = await api('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ whatsapp: { provider } })
    });
    state.config = config;
    applyProviderUI(provider);
    updateActiveChannelPill();
    toast(
      provider === 'qr'
        ? 'Canal activo: WhatsApp por Código QR.'
        : 'Canal activo: Meta WhatsApp Business Cloud API.',
      'ok'
    );
  } catch (err) {
    toast(err.message, 'err');
  }
}

$('btnProviderQr').addEventListener('click', () => selectProvider('qr'));
$('btnProviderCloud').addEventListener('click', () => selectProvider('cloud_api'));

// --- QR Live Status & Controls ---

function renderQrStatus(st) {
  state.qrStatus = st;
  const badge = $('qrStatusBadge');
  const connBanner = $('qrConnectedBanner');
  const errBanner = $('qrErrorBanner');
  const placeholder = $('qrPlaceholder');
  const img = $('qrCodeImg');

  connBanner.classList.add('hidden');
  errBanner.classList.add('hidden');
  img.classList.add('hidden');
  placeholder.classList.remove('hidden');

  if (st.error) {
    errBanner.textContent = st.error;
    errBanner.classList.remove('hidden');
  }

  switch (st.status) {
    case 'ready':
      badge.className = 'badge badge-ok';
      badge.textContent = 'Conectado ✓';
      connBanner.textContent = `WhatsApp conectado y listo para enviar: +${st.connectedNumber || '—'}${st.connectedName ? ` (${st.connectedName})` : ''}`;
      connBanner.classList.remove('hidden');
      placeholder.innerHTML =
        '✅ <strong>¡Sesión vinculada!</strong> Ya podés enviar un recibo de prueba acá al costado o ir a <strong>1. Procesar y Enviar</strong>.';
      stopQrPolling();
      break;
    case 'qr':
      badge.className = 'badge badge-info';
      badge.textContent = 'Escaneá el QR';
      if (st.qrDataUrl) {
        img.src = st.qrDataUrl;
        img.classList.remove('hidden');
        placeholder.classList.add('hidden');
      }
      startQrPolling();
      break;
    case 'authenticated':
      badge.className = 'badge badge-info';
      badge.textContent = 'Autenticando...';
      placeholder.textContent = 'QR escaneado correctamente. Cargando chats de WhatsApp Web...';
      startQrPolling();
      break;
    case 'initializing':
      badge.className = 'badge badge-info';
      badge.textContent = 'Iniciando Chrome...';
      placeholder.textContent =
        'Abriendo sesión segura de WhatsApp Web en segundo plano (puede demorar 10–15 segundos)...';
      startQrPolling();
      break;
    case 'error':
      badge.className = 'badge badge-err';
      badge.textContent = 'Error';
      placeholder.textContent = 'Hubo un problema al conectar. Probá nuevamente o cerrá sesión para reiniciar.';
      stopQrPolling();
      break;
    default:
      badge.className = 'badge badge-warn';
      badge.textContent = 'Desconectado';
      placeholder.innerHTML = st.hasSavedSession
        ? 'Tenés una sesión guardada. Hacé clic en <strong>"Conectar / Mostrar código QR"</strong> para reconectar sin volver a escanear.'
        : 'Hacé clic en <strong>"Conectar / Mostrar código QR"</strong> para vincular el WhatsApp de la empresa.';
      stopQrPolling();
      break;
  }

  updateActiveChannelPill();
}

async function refreshQrStatus() {
  try {
    const st = await api('/api/whatsapp/qr/status');
    renderQrStatus(st);
  } catch {
    // Ignore transient network errors during polling
  }
}

function startQrPolling() {
  if (state.qrPollTimer) return;
  state.qrPollTimer = setInterval(refreshQrStatus, 2000);
}

function stopQrPolling() {
  if (state.qrPollTimer) {
    clearInterval(state.qrPollTimer);
    state.qrPollTimer = null;
  }
}

$('btnQrStart').addEventListener('click', async () => {
  try {
    const st = await api('/api/whatsapp/qr/start', { method: 'POST' });
    renderQrStatus(st);
    startQrPolling();
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('btnQrStop').addEventListener('click', async () => {
  try {
    const st = await api('/api/whatsapp/qr/stop', { method: 'POST' });
    renderQrStatus(st);
    toast('Conexión pausada (la sesión queda guardada).', 'info');
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('btnQrLogout').addEventListener('click', async () => {
  if (
    !confirm(
      '¿Desvincular el número actual y borrar la sesión guardada? Podrás escanear el QR desde otro número de WhatsApp.'
    )
  ) {
    return;
  }
  try {
    const st = await api('/api/whatsapp/qr/logout', { method: 'POST' });
    renderQrStatus(st);
    toast('Sesión cerrada. Hacé clic en "Conectar / Mostrar código QR" para vincular otro número.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
});

function collectQrConfig() {
  const minSec = Math.max(2, Number($('qrMinDelaySec').value) || 5);
  const maxSec = Math.max(minSec, Number($('qrMaxDelaySec').value) || 10);
  return {
    provider: 'qr',
    captionTemplate: $('qrCaptionTemplate').value,
    qrMinDelayMs: minSec * 1000,
    qrMaxDelayMs: maxSec * 1000,
    defaultCountryCode: $('qrCountryCode').value.trim() || '549'
  };
}

$('btnSaveQrConfig').addEventListener('click', async () => {
  try {
    const { config } = await api('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ whatsapp: collectQrConfig() })
    });
    state.config = config;
    $('waCaptionTemplate').value = config.whatsapp.captionTemplate || '';
    $('waCountryCode').value = config.whatsapp.defaultCountryCode || '549';
    toast('Ajustes de WhatsApp QR guardados.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('btnQrTestSend').addEventListener('click', async () => {
  const testPhone = $('qrTestPhone').value.trim();
  if (!testPhone) {
    toast('Ingresá tu número de celular para recibir el recibo de prueba.', 'err');
    return;
  }
  if (!state.currentBatch) {
    toast('Primero procesá un PDF en la pestaña "1. Procesar y Enviar".', 'err');
    return;
  }
  const btn = $('btnQrTestSend');
  btn.disabled = true;
  btn.textContent = 'Enviando...';
  try {
    await api('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ whatsapp: collectQrConfig() })
    });
    const res = await api('/api/whatsapp/test-send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        batchId: state.currentBatch.id,
        testPhone
      })
    });
    toast(`¡Recibo de prueba enviado por WhatsApp QR a +${res.result.to}!`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Enviar prueba';
  }
});

// --- Meta Cloud API Controls ---

function toggleWaModeUI() {
  const isTemplate = $('waSendMode').value === 'template';
  $('waTemplateFields').classList.toggle('hidden', !isTemplate);
  $('waDocumentFields').classList.toggle('hidden', isTemplate);
}
$('waSendMode').addEventListener('change', toggleWaModeUI);

$('btnToggleToken').addEventListener('click', () => {
  const inp = $('waAccessToken');
  const hidden = inp.type === 'password';
  inp.type = hidden ? 'text' : 'password';
  $('btnToggleToken').textContent = hidden ? 'Ocultar' : 'Mostrar';
});

function collectWaConfig() {
  return {
    provider: 'cloud_api',
    phoneNumberId: $('waPhoneNumberId').value.trim(),
    accessToken: $('waAccessToken').value.trim(),
    apiVersion: $('waApiVersion').value.trim() || 'v22.0',
    defaultCountryCode: $('waCountryCode').value.trim() || '549',
    sendMode: $('waSendMode').value,
    templateName: $('waTemplateName').value.trim(),
    languageCode: $('waLanguageCode').value.trim() || 'es_AR',
    templateBodyMode: $('waTemplateBodyMode').value,
    captionTemplate: $('waCaptionTemplate').value,
    delayMs: Number($('waDelayMs').value) || 1200
  };
}

$('btnSaveWaConfig').addEventListener('click', async () => {
  try {
    const { config } = await api('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ whatsapp: collectWaConfig() })
    });
    state.config = config;
    updateActiveChannelPill();
    toast('Configuración de WhatsApp Business Cloud API guardada.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('btnTestWaConn').addEventListener('click', async () => {
  const box = $('waConnResult');
  box.className = 'banner banner-info';
  box.textContent = 'Probando conexión con Meta Graph API...';
  box.classList.remove('hidden');
  try {
    const res = await api('/api/whatsapp/test-connection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(collectWaConfig())
    });
    box.className = 'banner banner-ok';
    box.textContent = `Conexión exitosa ✓ — Línea: ${res.displayPhoneNumber || '(sin dato)'} | Nombre verificado: ${res.verifiedName || '—'} | Calidad: ${res.qualityRating || '—'}`;
  } catch (err) {
    box.className = 'banner banner-err';
    box.textContent = err.message;
  }
});

$('btnTestWaSend').addEventListener('click', async () => {
  const testPhone = $('waTestPhone').value.trim();
  if (!testPhone) {
    toast('Ingresá tu número de celular para recibir el recibo de prueba.', 'err');
    return;
  }
  if (!state.currentBatch) {
    toast('Primero procesá un PDF en la pestaña "1. Procesar y Enviar".', 'err');
    return;
  }
  try {
    await api('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ whatsapp: collectWaConfig() })
    });
    const res = await api('/api/whatsapp/test-send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        batchId: state.currentBatch.id,
        testPhone
      })
    });
    toast(`¡Recibo de prueba enviado a ${res.result.to}! ID: ${res.result.messageId || 'OK'}`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ==================== MODALS ====================

$('btnClosePdfModal').addEventListener('click', () => {
  $('pdfModal').classList.add('hidden');
  $('pdfModalFrame').src = 'about:blank';
});
$('pdfModal').addEventListener('click', (e) => {
  if (e.target === $('pdfModal')) {
    $('pdfModal').classList.add('hidden');
    $('pdfModalFrame').src = 'about:blank';
  }
});

$('btnCloseEmpModal').addEventListener('click', () => $('empModal').classList.add('hidden'));
$('btnCancelEmpModal').addEventListener('click', () => $('empModal').classList.add('hidden'));

init();
