import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.APP_DATA_DIR
  ? path.resolve(process.env.APP_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
export const BATCHES_DIR = path.join(DATA_DIR, 'batches');
export const OUTPUT_DIR = process.env.APP_OUTPUT_DIR
  ? path.resolve(process.env.APP_OUTPUT_DIR)
  : path.join(ROOT_DIR, 'output');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

export const EMPLOYEES_FILE = path.join(DATA_DIR, 'employees.json');
export const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
export const SIGNATURE_FILE = path.join(DATA_DIR, 'signature.png');

export const DEFAULT_CONFIG = {
  companyName: 'Gestor de Recibos',
  signature: {
    autoDetectAnchor: true,
    offsetX: 0,
    offsetY: 4,
    width: 90,
    opacity: 1,
    removeWhiteBg: true,
    whiteThreshold: 246
  },
  filenamePattern: '{NOMBRE} - {PERIODO}',
  whatsapp: {
    provider: 'qr', // 'qr' | 'cloud_api'
    apiVersion: 'v22.0',
    phoneNumberId: '',
    accessToken: '',
    sendMode: 'template', // 'template' | 'document'
    templateName: 'envio_recibo_sueldo',
    languageCode: 'es_AR',
    templateBodyMode: 'name_and_period', // 'none' | 'name_only' | 'name_and_period'
    captionTemplate: 'Hola {NOMBRE}, te enviamos tu recibo de sueldo correspondiente a {PERIODO}.',
    delayMs: 1200,
    qrMinDelayMs: 5000,
    qrMaxDelayMs: 10000,
    defaultCountryCode: '549'
  }
};

export function ensureDirectories() {
  for (const dir of [DATA_DIR, BATCHES_DIR, OUTPUT_DIR, UPLOADS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  if (!fs.existsSync(EMPLOYEES_FILE)) {
    fs.writeFileSync(EMPLOYEES_FILE, JSON.stringify([], null, 2), 'utf8');
  }
  if (!fs.existsSync(CONFIG_FILE)) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2), 'utf8');
  }
}

export function getEmployees() {
  ensureDirectories();
  const raw = fs.readFileSync(EMPLOYEES_FILE, 'utf8');
  return JSON.parse(raw);
}

export function saveEmployees(employees) {
  ensureDirectories();
  fs.writeFileSync(EMPLOYEES_FILE, JSON.stringify(employees, null, 2), 'utf8');
  return employees;
}

export function getConfig() {
  ensureDirectories();
  const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
  const parsed = JSON.parse(raw);
  return {
    ...DEFAULT_CONFIG,
    ...parsed,
    signature: { ...DEFAULT_CONFIG.signature, ...(parsed.signature || {}) },
    whatsapp: { ...DEFAULT_CONFIG.whatsapp, ...(parsed.whatsapp || {}) }
  };
}

export function saveConfig(nextConfig) {
  const current = getConfig();
  const merged = {
    ...current,
    ...nextConfig,
    signature: { ...current.signature, ...(nextConfig.signature || {}) },
    whatsapp: { ...current.whatsapp, ...(nextConfig.whatsapp || {}) }
  };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

export function getBatchPath(batchId) {
  return path.join(BATCHES_DIR, `${batchId}.json`);
}

export function saveBatch(batch) {
  ensureDirectories();
  fs.writeFileSync(getBatchPath(batch.id), JSON.stringify(batch, null, 2), 'utf8');
  return batch;
}

export function getBatch(batchId) {
  const filePath = getBatchPath(batchId);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function listBatches() {
  ensureDirectories();
  const files = fs.readdirSync(BATCHES_DIR).filter((f) => f.endsWith('.json'));
  const batches = files
    .map((f) => {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(BATCHES_DIR, f), 'utf8'));
        const total = data.items?.length || 0;
        const sent = (data.items || []).filter((i) => i.status === 'sent').length;
        const failed = (data.items || []).filter((i) => i.status === 'error').length;
        return {
          id: data.id,
          createdAt: data.createdAt,
          originalFilename: data.originalFilename,
          periodo: data.periodo,
          outputDir: data.outputDir,
          total,
          sent,
          failed
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return batches;
}

export function normalizeCuil(cuil) {
  return String(cuil || '').replace(/\D/g, '');
}

export function normalizeName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function sanitizeFilename(name) {
  return String(name || 'recibo')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
}
