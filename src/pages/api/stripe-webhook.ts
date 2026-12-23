// src/pages/api/stripe-webhook.ts
//
// Stripe avisa aquí cuando un pago con tarjeta se completó. Es lo que registra
// la venta aunque la clienta haya cerrado la página al terminar de pagar.
//
// Configuración (una sola vez), en Stripe → Desarrolladores → Webhooks:
//   · URL:     https://broquelizate.com/api/stripe-webhook
//   · Evento:  payment_intent.succeeded
//   · Copiar el "secreto de firma" (whsec_...) a STRIPE_WEBHOOK_SECRET en Netlify.
//
// Al contrario que Mercado Pago, aquí un fallo SÍ se contesta con error: Stripe
// reintenta durante tres días con pausas cada vez más largas, que es justo lo que
// se quiere si la base estaba caída.
import type { APIRoute } from 'astro';
import type Stripe from 'stripe';
import { aplicarPago, pedidoDelPago } from '@/utils/cobros';
import { getStripe, leerPaymentIntent } from '@/utils/stripe';

const responder = (texto: string, status = 200) => new Response(texto, { status });

export const POST: APIRoute = async ({ request }) => {
  const secreto = import.meta.env.STRIPE_WEBHOOK_SECRET;
  const stripe = getStripe();
  if (!stripe || !secreto) {
    console.error('❌ Webhook de Stripe sin configurar: falta STRIPE_SECRET_KEY o STRIPE_WEBHOOK_SECRET.');
    return responder('Sin configurar', 503);
  }

  let evento: Stripe.Event;
  try {
    // La firma se calcula sobre el texto exacto: no se puede leer con json().
    evento = await stripe.webhooks.constructEventAsync(
      await request.text(), request.headers.get('stripe-signature') ?? '', secreto,
    );
  } catch {
    // Cualquiera puede llamar a esta dirección; solo Stripe puede firmar.
    return responder('Firma no válida', 400);
  }

  if (evento.type !== 'payment_intent.succeeded') return responder('Ignorado');

  const pi = evento.data.object;
  try {
    const pedido = await pedidoDelPago('card', pi.id);
    if (!pedido) {
      // Un cobro hecho desde el panel de Stripe, por ejemplo. Reintentar no lo arregla.
      console.warn('⚠️ Stripe avisó de un pago que no es de ningún pedido:', pi.id);
      return responder('Sin pedido');
    }
    const resultado = await aplicarPago(
      pedido, leerPaymentIntent(pi), import.meta.env.PUBLIC_SITE_URL || new URL(request.url).origin,
    );
    console.log(`🔔 Stripe: ${pedido.orderNumber} → ${resultado}`);
    return responder(resultado);
  } catch (e) {
    console.error('❌ Webhook de Stripe:', pi.id, e);
    return responder('Error', 500);
  }
};
