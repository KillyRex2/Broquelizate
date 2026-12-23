// src/utils/paypal.ts
//
// Todo lo que la tienda le pregunta o le pide a PayPal.
import type { PagoConsultado } from './cobros';

const PAYPAL_API_BASE = 'https://api-m.paypal.com';

async function getAccessToken(): Promise<string> {
  const id = import.meta.env.PUBLIC_PAYPAL_CLIENT_ID;
  const secret = import.meta.env.PAYPAL_CLIENT_SECRET;
  if (!id || !secret) throw new Error('Credenciales de PayPal no configuradas en las variables de entorno.');

  const response = await fetch(`${PAYPAL_API_BASE}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    console.error('Error al obtener token de PayPal:', await response.text());
    throw new Error('No se pudo autenticar con PayPal.');
  }
  return (await response.json()).access_token;
}

async function pedirAPaypal(ruta: string, opciones: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const response = await fetch(`${PAYPAL_API_BASE}/v2/checkout/orders${ruta}`, {
    method: opciones.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${await getAccessToken()}`,
      ...opciones.headers,
    },
    body: opciones.body === undefined ? undefined : JSON.stringify(opciones.body),
    signal: AbortSignal.timeout(8000),
  });
  return { ok: response.ok, data: await response.json().catch(() => ({})) };
}

/** Traduce una orden de PayPal: cuenta lo que se capturó, no lo que se pidió. */
export function leerOrdenPaypal(data: any): PagoConsultado {
  const capturas: any[] = (data?.purchase_units ?? []).flatMap((u: any) => u?.payments?.captures ?? []);
  const monto = capturas
    .filter(c => c?.status === 'COMPLETED' && c?.amount?.currency_code === 'MXN')
    .reduce((s, c) => s + (parseFloat(c.amount.value) || 0), 0);

  if (monto > 0) return { estado: 'pagado', monto };
  // PayPal puede retener un cobro en revisión: ni pagado, ni abandonado.
  return { estado: capturas.some(c => c?.status === 'PENDING') ? 'en-proceso' : 'sin-pagar', monto: 0 };
}

/** Crea la orden de PayPal y devuelve su id. */
export async function crearOrdenPaypal(total: number, referencia: string): Promise<string> {
  const { ok, data } = await pedirAPaypal('', {
    method: 'POST',
    body: {
      intent: 'CAPTURE',
      purchase_units: [{ custom_id: referencia, amount: { currency_code: 'MXN', value: total.toFixed(2) } }],
    },
  });
  if (!ok || !data.id) {
    console.error('Error de la API de PayPal al crear orden:', data);
    throw new Error('No se pudo iniciar el pago con PayPal. Intenta de nuevo.');
  }
  return data.id;
}

/**
 * Cobra una orden que la clienta ya aprobó. Nunca se cobra dos veces: PayPal
 * reconoce el PayPal-Request-Id y devuelve el mismo resultado.
 */
export async function capturarOrdenPaypal(id: string): Promise<PagoConsultado> {
  const { ok, data } = await pedirAPaypal(`/${encodeURIComponent(id)}/capture`, {
    method: 'POST',
    headers: { 'PayPal-Request-Id': `captura-${id}`, Prefer: 'return=representation' },
  });
  const pago = ok ? leerOrdenPaypal(data) : null;
  if (pago && pago.estado !== 'sin-pagar') return pago;

  // "Ya estaba capturada" llega como error, y es justo un pago bueno.
  console.error('PayPal no confirmó la captura, se consulta la orden:', id, data?.details ?? data);
  return pagosPaypal.consultar(id);
}

export const pagosPaypal = {
  consultar: async (id: string): Promise<PagoConsultado> => {
    const { ok, data } = await pedirAPaypal(`/${encodeURIComponent(id)}`);
    if (ok) return leerOrdenPaypal(data);
    // Las órdenes que nadie pagó caducan y PayPal deja de encontrarlas.
    if (data?.name === 'RESOURCE_NOT_FOUND') return { estado: 'sin-pagar', monto: 0 };
    throw new Error(`PayPal no contestó por la orden ${id}: ${data?.name ?? 'sin detalle'}`);
  },

  /** No hace falta avisarle: solo este servidor captura, y no captura pedidos cerrados. */
  anular: async (): Promise<void> => {},
};
