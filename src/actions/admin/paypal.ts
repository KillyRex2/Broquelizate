// src/actions/admin/paypal.ts
//
// Pago con PayPal. El pedido se guarda como pendiente antes de abrir la ventana
// de PayPal, y se cobra y se confirma aquí en una sola llamada: si la clienta
// cierra la página a la mitad, el servidor termina igual (ver utils/cobros).
import { defineAction, ActionError } from 'astro:actions';
import { z } from 'astro:schema';
import { CheckoutError, priceCheckout, toIncomingItems, AMOUNT_TOLERANCE, formatMXN } from '@/utils/checkout';
import { aplicarPago, cerrarIntentoAnterior, guardarPedidoEnEspera, limpiarDireccion, pedidoDelPago } from '@/utils/cobros';
import { esVenta } from '@/utils/order-status';
import { capturarOrdenPaypal, crearOrdenPaypal } from '@/utils/paypal';

const sitio = (url: URL) => import.meta.env.PUBLIC_SITE_URL || url.origin;

export const createPaypalOrder = defineAction({
  accept: 'json',
  input: z.object({
    /** Total que ve el cliente; solo para avisarle si cambió. */
    total: z.number().optional(),
    products: z.array(z.object({
      id: z.string(),
      quantity: z.number(),
      combinationId: z.string().nullish(),
      variantId: z.string().nullish(),
    }).passthrough()).min(1, 'El carrito está vacío.'),
    customerEmail: z.string({ required_error: 'Recarga la página para continuar con tu pago.' }).trim().min(1, 'Falta tu correo.'),
    customerName: z.string().optional(),
    shippingAddress: z.record(z.unknown()).optional(),
    deliveryMethod: z.string().optional(),
    shippingInfo: z.object({
      quoteId: z.string().nullish(),
      carrier: z.string().nullish(),
      service: z.string().nullish(),
    }).passthrough().nullish(),
    /** Referencia del intento anterior de esta misma compra, si hubo. */
    reference: z.string().nullish(),
  }),
  handler: async (input, context) => {
    try {
      const customerEmail = context.locals.user?.email || input.customerEmail;
      const customerName = input.customerName ?? '';
      const direccion = limpiarDireccion(input.shippingAddress, customerName);
      const checkout = await priceCheckout({
        products: toIncomingItems(input.products),
        deliveryMethod: input.deliveryMethod,
        shipping: input.shippingInfo,
        destinationPostalCode: direccion.postalCode,
        checkStock: true,
      });

      if (input.total != null && Math.abs(input.total - checkout.total) > AMOUNT_TOLERANCE) {
        throw new CheckoutError(`El total de tu pedido cambió a ${formatMXN(checkout.total)}. Recarga la página para ver el monto actualizado.`);
      }

      const yaPagado = await cerrarIntentoAnterior(input.reference, checkout.total, sitio(context.url));
      if (yaPagado) return { alreadyPaid: true as const, orderId: yaPagado.id };

      const referencia = crypto.randomUUID();
      const paypalOrderId = await crearOrdenPaypal(checkout.total, referencia);
      await guardarPedidoEnEspera({
        metodo: 'paypal', paymentId: paypalOrderId, referencia, checkout, customerEmail, customerName,
        shippingAddress: direccion,
      });
      return { alreadyPaid: false as const, paypalOrderId, reference: referencia };
    } catch (e) {
      if (e instanceof CheckoutError) throw new ActionError({ code: 'BAD_REQUEST', message: e.message });
      console.error('Error en createPaypalOrder:', e);
      throw new ActionError({ code: 'INTERNAL_SERVER_ERROR', message: 'No se pudo iniciar el pago con PayPal. No se te cobró nada; intenta de nuevo.' });
    }
  },
});

export const capturePaypalOrder = defineAction({
  accept: 'json',
  input: z.object({ orderId: z.string() }),
  handler: async ({ orderId }, context) => {
    // Sin pedido que lo espere, no se cobra.
    const pedido = await pedidoDelPago('paypal', orderId);
    if (!pedido || pedido.status === 'cancelled') {
      throw new ActionError({ code: 'BAD_REQUEST', message: 'Este pago ya no está vigente y no se te cobró nada. Recarga la página e intenta de nuevo.' });
    }
    const listo = { orderId: pedido.id, orderNumber: pedido.orderNumber };
    if (esVenta(pedido.status)) return listo;

    let resultado;
    try {
      resultado = await aplicarPago(pedido, await capturarOrdenPaypal(orderId), sitio(context.url));
    } catch (e) {
      console.error('Error en capturePaypalOrder:', orderId, e);
      // Puede haberse cobrado sin que llegara la respuesta: no se invita a pagar otra vez.
      throw new ActionError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `No pudimos confirmar tu pago con PayPal. Antes de volver a pagar, revisa tu correo o escríbenos con tu número de pedido: ${pedido.orderNumber}.`,
      });
    }
    if (resultado === 'sin-pagar') {
      throw new ActionError({ code: 'BAD_REQUEST', message: 'PayPal no pudo cobrar con ese método y no se te cobró nada. Prueba con otra tarjeta o cuenta.' });
    }
    // 'en-proceso' también pasa: la página del pedido dice que falta confirmarse.
    return listo;
  },
});
