// src/utils/mercadopago-retorno.ts
//
// Qué hacer cuando el navegador vuelve de Mercado Pago a /order-success.
//
// Mercado Pago regresa a la persona con ?status=approved&external_reference=...
// en la dirección. Esos parámetros los puede escribir cualquiera, y la página
// los daba por buenos: bastaba abrir
//
//   /order-success?external_reference=<la suya>&status=approved
//
// para dejar pagado un pedido sin haber pagado nada, con su stock descontado y
// el correo de venta nueva en la tienda.
//
// De la dirección ya solo se toma QUÉ pago preguntar. Si está pagado y de qué
// pedido es lo dice Mercado Pago, consultado con la credencial del servidor.

import { MercadoPagoConfig, Payment } from 'mercadopago';
import { confirmOrderByReference } from './mercadopago-orders';

/**
 * Confirma el pedido si Mercado Pago dice que ese pago está aprobado y es suyo.
 *
 * Nunca lanza. Si Mercado Pago no contesta, el pedido se queda pendiente y lo
 * confirma el webhook, que es el camino de siempre: esperar unos segundos es
 * mucho mejor que confirmar una venta que quizá no existe.
 */
export async function confirmarRetornoDeMercadoPago(
  externalReference: string,
  paymentId: string | null
): Promise<void> {
  if (!paymentId || !/^\d+$/.test(paymentId)) return;

  const accessToken = import.meta.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!accessToken) {
    console.error('⚠️ Retorno MP sin MERCADOPAGO_ACCESS_TOKEN: el pedido queda pendiente.');
    return;
  }

  try {
    const client = new MercadoPagoConfig({ accessToken, options: { timeout: 6000 } });
    const pago = await new Payment(client).get({ id: paymentId });

    if (pago.status !== 'approved') return;

    // Un pago aprobado de OTRO pedido no sirve para este: si no, con una compra
    // barata y real se podrían confirmar todas las que se quisiera.
    if (pago.external_reference !== externalReference) {
      console.error('⚠️ Retorno MP: el pago no corresponde a ese pedido', { externalReference, paymentId });
      return;
    }

    await confirmOrderByReference(externalReference, pago.id);
  } catch (e) {
    console.error('⚠️ Retorno MP: no se pudo verificar el pago; lo confirmará el webhook.', { externalReference, paymentId }, e);
  }
}
