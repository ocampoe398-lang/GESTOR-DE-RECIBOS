import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import QRCode from 'qrcode';
import pkg from 'whatsapp-web.js';
import { DATA_DIR } from './storage.js';
import { normalizePhone } from './whatsappService.js';

const { Client, LocalAuth, MessageMedia } = pkg;

const SESSION_PREFIX = 'gestor-recibos-';

// Store Chromium profile & per-PC browser preference in local AppData (never inside
// OneDrive / Documents / Desktop where synced folders break Chromium SingletonLock).
const LOCAL_WA_ROOT = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, 'GestorRecibos')
  : path.join(os.tmpdir(), 'GestorRecibos');

const AUTH_DATA_PATH = path.join(LOCAL_WA_ROOT, 'wwebjs_auth');
const BROWSER_PREF_FILE = path.join(LOCAL_WA_ROOT, 'browser_pref.json');

function ensureAuthDir() {
  if (!fs.existsSync(AUTH_DATA_PATH)) {
    fs.mkdirSync(AUTH_DATA_PATH, { recursive: true });
  }
}

function loadPreferredBrowser() {
  try {
    if (fs.existsSync(BROWSER_PREF_FILE)) {
      return JSON.parse(fs.readFileSync(BROWSER_PREF_FILE, 'utf8'));
    }
  } catch {
    // Ignore corrupt pref file
  }
  return null;
}

function savePreferredBrowser(attempt) {
  try {
    ensureAuthDir();
    fs.writeFileSync(
      BROWSER_PREF_FILE,
      JSON.stringify(
        {
          label: attempt.label,
          clientId: attempt.clientId,
          exe: attempt.exe,
          headless: attempt.headless,
          savedAt: new Date().toISOString()
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // Non-critical
  }
}

/**
 * Safely stops only orphaned Chrome/Edge processes using our dedicated WhatsApp profile
 * (never touches the user's normal browser windows) and clears stale Chromium lock files.
 */
function cleanupStaleChromeSession() {
  if (process.platform === 'win32') {
    try {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*session-${SESSION_PREFIX}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
        ],
        { stdio: 'ignore', timeout: 6000, windowsHide: true }
      );
    } catch {
      // Ignore if no matching processes exist
    }
  }

  const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile', 'DevToolsActivePort'];
  for (const sub of ['session-gestor-recibos-chrome', 'session-gestor-recibos-edge']) {
    for (const name of lockFiles) {
      const fp = path.join(AUTH_DATA_PATH, sub, name);
      try {
        if (fs.existsSync(fp)) fs.rmSync(fp, { force: true });
      } catch {
        // Ignore if locked
      }
    }
  }
}

const qrState = {
  status: 'disconnected', // 'disconnected' | 'initializing' | 'qr' | 'authenticated' | 'ready' | 'error'
  qrDataUrl: null,
  connectedNumber: null,
  connectedName: null,
  error: null,
  browserPath: null,
  updatedAt: new Date().toISOString()
};

let client = null;
let initializing = false;

function setState(patch) {
  Object.assign(qrState, patch, { updatedAt: new Date().toISOString() });
}

export function findAllBrowserExecutables() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    { name: 'Google Chrome', clientId: 'gestor-recibos-chrome', exe: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
    { name: 'Google Chrome (x86)', clientId: 'gestor-recibos-chrome', exe: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
    { name: 'Google Chrome (Usuario)', clientId: 'gestor-recibos-chrome', exe: path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe') },
    { name: 'Microsoft Edge', clientId: 'gestor-recibos-edge', exe: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
    { name: 'Microsoft Edge (x64)', clientId: 'gestor-recibos-edge', exe: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' }
  ];
  const found = [];
  const seen = new Set();
  for (const c of candidates) {
    if (c.exe && fs.existsSync(c.exe) && !seen.has(c.exe.toLowerCase())) {
      seen.add(c.exe.toLowerCase());
      found.push(c);
    }
  }
  return found;
}

export function findLocalBrowserExecutable() {
  const all = findAllBrowserExecutables();
  return all[0]?.exe || null;
}

export function getQrStatus() {
  const hasSavedSession =
    fs.existsSync(path.join(AUTH_DATA_PATH, 'session-gestor-recibos-chrome')) ||
    fs.existsSync(path.join(AUTH_DATA_PATH, 'session-gestor-recibos-edge'));
  return {
    ...qrState,
    hasSavedSession
  };
}

function buildLaunchAttempts(browsers) {
  const attempts = [];
  // 1. Try each installed browser in headless mode first (Puppeteer 24 uses boolean true for --headless=new)
  for (const b of browsers) {
    attempts.push({
      label: `${b.name} (segundo plano)`,
      clientId: b.clientId,
      exe: b.exe,
      headless: true
    });
  }
  // 2. Final bulletproof fallback: visible auxiliary window (bypasses corporate/antivirus headless blocks & Chrome Code 21)
  for (const b of browsers) {
    attempts.push({
      label: `${b.name} (ventana auxiliar)`,
      clientId: b.clientId,
      exe: b.exe,
      headless: false
    });
  }

  // Promote previously working browser on this PC to Attempt #1 to skip failed retries!
  const pref = loadPreferredBrowser();
  if (pref && pref.exe) {
    const idx = attempts.findIndex(
      (a) =>
        a.exe.toLowerCase() === String(pref.exe).toLowerCase() &&
        a.headless === Boolean(pref.headless)
    );
    if (idx > 0) {
      const [winner] = attempts.splice(idx, 1);
      attempts.unshift(winner);
    }
  }

  return attempts;
}

function createClientForAttempt(attempt) {
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-component-update',
    '--disable-domain-reliability',
    '--disable-features=TranslateUI',
    '--no-pings',
    '--metrics-recording-only',
    '--mute-audio'
  ];
  if (attempt.headless === false) {
    args.push('--window-size=460,620', '--window-position=40,40');
  }

  return new Client({
    authStrategy: new LocalAuth({
      clientId: attempt.clientId,
      dataPath: AUTH_DATA_PATH
    }),
    webVersionCache: {
      type: 'local',
      path: path.join(LOCAL_WA_ROOT, 'wwebjs_cache')
    },
    puppeteer: {
      executablePath: attempt.exe,
      headless: attempt.headless,
      timeout: 60000,
      args
    }
  });
}

function attachClientListeners(activeClient, attempt) {
  activeClient.on('qr', async (qr) => {
    savePreferredBrowser(attempt);
    try {
      const qrDataUrl = await QRCode.toDataURL(qr, {
        width: 280,
        margin: 2,
        color: { dark: '#0f172a', light: '#ffffff' }
      });
      setState({
        status: 'qr',
        qrDataUrl,
        connectedNumber: null,
        connectedName: null,
        error: null
      });
    } catch (err) {
      setState({ status: 'error', error: `Error generando código QR: ${err.message}` });
    }
  });

  activeClient.on('authenticated', () => {
    savePreferredBrowser(attempt);
    setState({
      status: 'authenticated',
      qrDataUrl: null,
      error: null
    });
  });

  activeClient.on('auth_failure', (msg) => {
    setState({
      status: 'error',
      qrDataUrl: null,
      error: `Falló la autenticación de WhatsApp Web: ${msg || 'intentá cerrar sesión y escanear de nuevo.'}`
    });
  });

  activeClient.on('ready', () => {
    savePreferredBrowser(attempt);
    const widUser = activeClient?.info?.wid?.user || null;
    const pushname = activeClient?.info?.pushname || null;
    setState({
      status: 'ready',
      qrDataUrl: null,
      connectedNumber: widUser,
      connectedName: pushname,
      error: null
    });
    console.log(`[WhatsApp QR] Conectado correctamente (${attempt.label}): ${pushname || ''} (+${widUser || '?'})`);
  });

  activeClient.on('disconnected', (reason) => {
    console.log(`[WhatsApp QR] Desconectado: ${reason}`);
    setState({
      status: 'disconnected',
      qrDataUrl: null,
      connectedNumber: null,
      connectedName: null,
      error: reason ? `Sesión desconectada (${reason}).` : null
    });
    if (client === activeClient) {
      client = null;
    }
  });
}

export async function startWhatsAppQr() {
  if (
    initializing ||
    (client &&
      (qrState.status === 'ready' ||
        qrState.status === 'qr' ||
        qrState.status === 'authenticated' ||
        qrState.status === 'initializing'))
  ) {
    return getQrStatus();
  }

  const browsers = findAllBrowserExecutables();
  if (browsers.length === 0) {
    setState({
      status: 'error',
      error: 'No se encontró Google Chrome ni Microsoft Edge instalado en esta PC.'
    });
    throw new Error(qrState.error);
  }

  initializing = true;
  ensureAuthDir();
  setState({
    status: 'initializing',
    qrDataUrl: null,
    error: null,
    browserPath: browsers[0].exe
  });

  const attempts = buildLaunchAttempts(browsers);

  // Run initialization with automatic browser fallback asynchronously
  (async () => {
    let lastError = null;

    for (let i = 0; i < attempts.length; i++) {
      const attempt = attempts[i];
      console.log(`[WhatsApp QR] Intento ${i + 1}/${attempts.length}: ${attempt.label}`);
      cleanupStaleChromeSession();

      const candidateClient = createClientForAttempt(attempt);
      attachClientListeners(candidateClient, attempt);
      client = candidateClient;
      setState({ browserPath: attempt.exe });

      try {
        await candidateClient.initialize();
        savePreferredBrowser(attempt);
        lastError = null;
        break; // Success!
      } catch (err) {
        lastError = err;
        console.error(`[WhatsApp QR] Falló ${attempt.label}:`, err?.message || err);
        try {
          await candidateClient.destroy();
        } catch {
          // Ignore cleanup errors
        }
        if (client === candidateClient) {
          client = null;
        }
        cleanupStaleChromeSession();
      }
    }

    initializing = false;

    if (lastError) {
      setState({
        status: 'error',
        qrDataUrl: null,
        error: `No se pudo iniciar WhatsApp Web (se probaron Chrome y Edge): ${lastError.message}`
      });
    }
  })();

  return getQrStatus();
}

export async function stopWhatsAppQr({ clearSession = false } = {}) {
  initializing = false;
  try {
    if (client) {
      if (clearSession && qrState.status === 'ready') {
        try {
          await client.logout();
        } catch {
          // Ignore logout errors when closing
        }
      }
      try {
        await client.destroy();
      } catch {
        // Ignore destroy errors
      }
    }
  } finally {
    client = null;
    cleanupStaleChromeSession();
    if (clearSession && fs.existsSync(AUTH_DATA_PATH)) {
      try {
        fs.rmSync(AUTH_DATA_PATH, { recursive: true, force: true });
      } catch {
        // Windows file lock fallback
      }
    }
    setState({
      status: 'disconnected',
      qrDataUrl: null,
      connectedNumber: null,
      connectedName: null,
      error: null
    });
  }
  return getQrStatus();
}

export async function sendReceiptViaQr({ pdfPath, filename, telefono, nombre, periodo, waConfig }) {
  if (!client || qrState.status !== 'ready') {
    throw new Error(
      'WhatsApp Web (QR) no está conectado. Andá a la pestaña "4. Config. WhatsApp" y escaneá el código QR primero.'
    );
  }
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`No se encontró el archivo PDF en disco: ${pdfPath}`);
  }

  const normalized = normalizePhone(telefono, waConfig.defaultCountryCode || '549');
  if (!normalized || normalized.length < 10) {
    throw new Error(`Número de teléfono inválido: "${telefono}"`);
  }

  let numberId = await client.getNumberId(normalized);
  if (!numberId && normalized.startsWith('549')) {
    const alt = `54${normalized.slice(3)}`;
    numberId = await client.getNumberId(alt);
  }
  if (!numberId) {
    throw new Error(
      `El número ${telefono} (${normalized}) no figura con WhatsApp activo. Revisá que el código de área y número sean correctos.`
    );
  }

  const caption = (
    waConfig.captionTemplate ||
    'Hola {NOMBRE}, te enviamos tu recibo de sueldo correspondiente a {PERIODO}.'
  )
    .replace(/\{NOMBRE\}/gi, nombre || '')
    .replace(/\{PERIODO\}/gi, periodo || '');

  const media = MessageMedia.fromFilePath(pdfPath);
  media.filename = filename;

  const sentMsg = await client.sendMessage(numberId._serialized, media, {
    caption,
    sendMediaAsDocument: true
  });

  return {
    success: true,
    to: numberId.user || normalized,
    messageId: sentMsg?.id?._serialized || null
  };
}
