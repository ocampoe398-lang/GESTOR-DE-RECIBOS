import fs from 'fs';

/**
 * Normalizes phone numbers for WhatsApp Business Cloud API (Argentina-friendly).
 * Examples:
 *  - "11 5555-4444"         -> "5491155554444"
 *  - "011 15-5555-4444"     -> "5491155554444"
 *  - "+54 9 11 5555-4444"   -> "5491155554444"
 *  - "541155554444"         -> "5491155554444"
 *  - "+1 415 555 2671"      -> "14155552671"
 */
export function normalizePhone(rawPhone, defaultCountryCode = '549') {
  const trimmed = String(rawPhone || '').trim();
  if (!trimmed) return '';

  const hasExplicitPlus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';

  // International explicit non-Argentina number
  if (hasExplicitPlus && !digits.startsWith('54')) {
    return digits;
  }

  // Argentina handling
  if (defaultCountryCode === '549') {
    if (digits.startsWith('549') && digits.length >= 12) {
      return digits;
    }
    if (digits.startsWith('54') && !digits.startsWith('549') && digits.length === 12) {
      return `549${digits.slice(2)}`;
    }
    if (digits.startsWith('0')) {
      digits = digits.slice(1);
    }
    // Strip mobile "15" prefix for Buenos Aires (11 15 XXXX-XXXX)
    if (digits.startsWith('1115') && digits.length === 12) {
      digits = `11${digits.slice(4)}`;
    }
    // Strip leading "15" (assuming AMBA area code 11 if only 10 digits starting with 15)
    if (digits.startsWith('15') && digits.length === 10) {
      digits = `11${digits.slice(2)}`;
    }
    if (digits.length === 10) {
      return `549${digits}`;
    }
  } else if (digits.length <= 10 && defaultCountryCode) {
    return `${defaultCountryCode}${digits}`;
  }

  return digits;
}

function translateMetaError(errObj) {
  if (!errObj) return 'Error desconocido de Meta Graph API';
  const code = errObj.code;
  const subcode = errObj.error_subcode;
  const msg = errObj.message || JSON.stringify(errObj);
  const details = errObj.error_data?.details ? ` (${errObj.error_data.details})` : '';

  const hints = {
    190: 'El Access Token expiró o es inválido. Generá un token nuevo (o permanente de Usuario del Sistema) en Meta Business.',
    100: 'Parámetro inválido o Phone Number ID incorrecto.',
    131030: 'El número destino no está en la lista de destinatarios de prueba permitidos en tu app de Meta (modo Desarrollo).',
    132000: 'La cantidad de variables {{1}}/{{2}} no coincide con la plantilla aprobada en Meta.',
    132001: 'No existe una plantilla aprobada con ese nombre e idioma exacto en tu cuenta de WhatsApp Business.',
    131047: 'Pasaron más de 24 horas desde el último mensaje del empleado. Usá el modo "Plantilla aprobada (Template)".',
    131026: 'WhatsApp no pudo entregar el mensaje (verificá que el número tenga WhatsApp activo y formato internacional).'
  };

  const hint = hints[code] ? ` — Sugerencia: ${hints[code]}` : '';
  return `[Meta #${code || '?'}${subcode ? `/${subcode}` : ''}] ${msg}${details}${hint}`;
}

function getBaseUrl(waConfig) {
  const version = (waConfig.apiVersion || 'v22.0').trim();
  const phoneNumberId = String(waConfig.phoneNumberId || '').trim();
  return `https://graph.facebook.com/${version}/${phoneNumberId}`;
}

export async function testWhatsAppConnection(waConfig) {
  const phoneNumberId = String(waConfig.phoneNumberId || '').trim();
  const accessToken = String(waConfig.accessToken || '').trim();
  if (!phoneNumberId || !accessToken) {
    throw new Error('Completá el Phone Number ID y el Access Token antes de probar la conexión.');
  }

  const version = (waConfig.apiVersion || 'v22.0').trim();
  const url = `https://graph.facebook.com/${version}/${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const data = await resp.json();

  if (!resp.ok || data.error) {
    throw new Error(translateMetaError(data.error || { message: `HTTP ${resp.status}` }));
  }

  return {
    ok: true,
    displayPhoneNumber: data.display_phone_number || '',
    verifiedName: data.verified_name || '',
    qualityRating: data.quality_rating || ''
  };
}

export async function uploadPdfMedia(pdfPath, filename, waConfig) {
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`No se encontró el archivo PDF en disco: ${pdfPath}`);
  }
  const pdfBuffer = fs.readFileSync(pdfPath);
  const blob = new Blob([pdfBuffer], { type: 'application/pdf' });

  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', 'application/pdf');
  form.append('file', blob, filename);

  const resp = await fetch(`${getBaseUrl(waConfig)}/media`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${String(waConfig.accessToken).trim()}`
    },
    body: form
  });

  const data = await resp.json();
  if (!resp.ok || data.error || !data.id) {
    throw new Error(translateMetaError(data.error || { message: `Error subiendo PDF (HTTP ${resp.status})` }));
  }

  return data.id;
}

export async function sendReceiptViaWhatsApp({ pdfPath, filename, telefono, nombre, periodo, waConfig }) {
  const phoneNumberId = String(waConfig.phoneNumberId || '').trim();
  const accessToken = String(waConfig.accessToken || '').trim();
  if (!phoneNumberId || !accessToken) {
    throw new Error('Falta configurar el Phone Number ID o Access Token de WhatsApp Business Cloud API.');
  }

  const to = normalizePhone(telefono, waConfig.defaultCountryCode || '549');
  if (!to || to.length < 10) {
    throw new Error(`Número de teléfono inválido: "${telefono}"`);
  }

  // Step 1: Upload signed PDF to Meta Media API
  const mediaId = await uploadPdfMedia(pdfPath, filename, waConfig);

  // Step 2: Send message (Template or Direct Document)
  let payload;
  if ((waConfig.sendMode || 'template') === 'template') {
    const components = [
      {
        type: 'header',
        parameters: [
          {
            type: 'document',
            document: {
              id: mediaId,
              filename
            }
          }
        ]
      }
    ];

    const bodyMode = waConfig.templateBodyMode || 'name_and_period';
    if (bodyMode === 'name_and_period') {
      components.push({
        type: 'body',
        parameters: [
          { type: 'text', text: nombre || 'Empleado' },
          { type: 'text', text: periodo || 'el período actual' }
        ]
      });
    } else if (bodyMode === 'name_only') {
      components.push({
        type: 'body',
        parameters: [{ type: 'text', text: nombre || 'Empleado' }]
      });
    }

    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template: {
        name: String(waConfig.templateName || 'envio_recibo_sueldo').trim(),
        language: {
          code: String(waConfig.languageCode || 'es_AR').trim()
        },
        components
      }
    };
  } else {
    const caption = (waConfig.captionTemplate || 'Hola {NOMBRE}, te enviamos tu recibo de sueldo correspondiente a {PERIODO}.')
      .replace(/\{NOMBRE\}/gi, nombre || '')
      .replace(/\{PERIODO\}/gi, periodo || '');

    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'document',
      document: {
        id: mediaId,
        filename,
        caption
      }
    };
  }

  const resp = await fetch(`${getBaseUrl(waConfig)}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  const data = await resp.json();
  if (!resp.ok || data.error) {
    throw new Error(translateMetaError(data.error || { message: `Error enviando mensaje (HTTP ${resp.status})` }));
  }

  return {
    success: true,
    to,
    mediaId,
    messageId: data.messages?.[0]?.id || null
  };
}
