// src/utils/stripe.ts
//
// Todo lo que la tienda le pregunta o le pide a Stripe.
import Stripe from 'stripe';
import type { PagoConsultado } from './cobros';

/**
 * null si falta la llave: quien llama decide qué contestar.
 *
 * La versión de la API va fija: actualizar el paquete no cambia cómo contesta Stripe.
 */
export function getStripe(): Stripe | null {
  const secret = import.meta.env.STRIPE_SECRET_KEY;
  return secret ? new Stripe(secret, { apiVersion: '2025-04-30.basil' as Stripe.LatestApiVersion, timeout: 8000 }) : null;
}

const exigirStripe = (): Stripe => {
  const stripe = getStripe();
  if (!stripe) throw new Error('STRIPE_SECRET_KEY no está configurada');
  return stripe;
};

/** Traduce un PaymentIntent. Vale igual si llegó por consulta o por webhook. */
export function leerPaymentIntent(pi: Pick<Stripe.PaymentIntent, 'status' | 'currency' | 'amount_received'>): PagoConsultado {
  if (pi.status === 'succeeded' && pi.currency === 'mxn') {
    return { estado: 'pagado', monto: pi.amount_received / 100 };
  }
  // 'processing' ya no lo controla la clienta: el banco todavía no contesta.
  return { estado: pi.status === 'processing' ? 'en-proceso' : 'sin-pagar', monto: 0 };
}

export const pagosStripe = {
  consultar: async (id: string): Promise<PagoConsultado> =>
    leerPaymentIntent(await exigirStripe().paymentIntents.retrieve(id)),

  /** Deja de aceptar pagos en ese intento. Lanza si Stripe no lo permite (por ejemplo, si ya se pagó). */
  anular: async (id: string): Promise<void> => {
    const stripe = exigirStripe();
    const pi = await stripe.paymentIntents.retrieve(id);
    if (pi.status !== 'canceled') await stripe.paymentIntents.cancel(id);
  },
};
