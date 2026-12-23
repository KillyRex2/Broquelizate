// src/pages/api/create-payment-intent.ts
//
// Empieza un pago con tarjeta.
//
// El monto lo calcula el SERVIDOR (priceCheckout): precios desde la base + envío
// desde la cotización guardada. Y el pedido queda guardado como pendiente ANTES
// de contestar: sin la respuesta el navegador no puede cobrar, así que no hay
// forma de que exista un cobro sin su pedido (ver utils/cobros).
import type { APIRoute } from 'astro';
import type Stripe from 'stripe';
import { CheckoutError, priceCheckout, toIncomingItems, AMOUNT_TOLERANCE, formatMXN } from '@/utils/checkout';
import { cerrarIntentoAnterior, guardarPedidoEnEspera, limpiarDireccion } from '@/utils/cobros';
import { getStripe, pagosStripe } from '@/utils/stripe';

interface PaymentIntentRequest {
  products: unknown[];
  /** Total que ve el cliente; solo se usa para avisarle si cambió. */
  total?: number;
  customerEmail: string;
  customerName?: string;
  shippingAddress?: Record<string, unknown>;
  shippingInfo?: { quoteId?: string; carrier?: string; service?: string } | null;
  /** 'delivery' | 'pickup' */
  deliveryMethod?: string;
  /** Referencia del intento anterior de esta misma compra, si hubo. */
  reference?: string;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

/** Busca el cliente en Stripe por correo o lo crea. Si falla, se cobra sin él. */
async function clienteDeStripe(
  stripe: Stripe, email: string, name: string, phone: string | undefined, address: Stripe.AddressParam | undefined,
): Promise<string | undefined> {
  try {
    const { data: [existente] } = await stripe.customers.list({ email, limit: 1 });
    if (!existente) return (await stripe.customers.create({ email, name: name || undefined, phone, address })).id;
    if (name && existente.name !== name) await stripe.customers.update(existente.id, { name });
    return existente.id;
  } catch (e) {
    console.warn('⚠️ No se pudo crear/buscar cliente:', e);
    return undefined;
  }
}

export const POST: APIRoute = async ({ request, locals }) => {
  const stripe = getStripe();
  if (!stripe) {
    console.error('❌ STRIPE_SECRET_KEY no está configurada');
    return json({ error: 'Stripe no está configurado correctamente' }, 500);
  }

  try {
    const body: PaymentIntentRequest = await request.json();
    const siteUrl = import.meta.env.PUBLIC_SITE_URL || new URL(request.url).origin;
    // Con sesión, el pedido queda en su cuenta aunque haya escrito otro correo.
    const customerEmail = String((locals as any)?.user?.email || body.customerEmail || '').trim();
    const customerName = String(body.customerName || '').trim();
    if (!customerEmail) return json({ error: 'El email del cliente es requerido' }, 400);

    const direccion = limpiarDireccion(body.shippingAddress, customerName);
    const checkout = await priceCheckout({
      products: toIncomingItems(body.products),
      deliveryMethod: body.deliveryMethod,
      shipping: body.shippingInfo,
      destinationPostalCode: direccion.postalCode,
      checkStock: true, // sin existencias no se cobra
    });

    // Si lo que ve el cliente no es lo que se le va a cobrar, se le avisa antes.
    const clientTotal = Number(body.total);
    if (Number.isFinite(clientTotal) && Math.abs(clientTotal - checkout.total) > AMOUNT_TOLERANCE) {
      return json({
        error: `El total de tu pedido cambió a ${formatMXN(checkout.total)}. Recarga la página para ver el monto actualizado.`,
        total: checkout.total,
      }, 409);
    }

    const yaPagado = await cerrarIntentoAnterior(body.reference, checkout.total, siteUrl);
    if (yaPagado) return json({ alreadyPaid: true, orderId: yaPagado.id });

    // En "Recoger en tienda" no hay domicilio del cliente
    const address: Stripe.AddressParam | undefined = checkout.deliveryMethod === 'pickup' ? undefined : {
      line1: direccion.streetAddress || '',
      line2: direccion.neighborhood,
      city: direccion.city,
      state: direccion.state,
      postal_code: direccion.postalCode,
      country: 'MX',
    };

    const referencia = crypto.randomUUID();
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(checkout.total * 100),
      currency: 'mxn',
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
      receipt_email: customerEmail,
      description: `Pedido Broquelizate - ${checkout.itemsCount} producto(s)`,
      // Para encontrarlo desde el panel de Stripe. El detalle está en el pedido.
      metadata: {
        reference: referencia,
        subtotal: String(checkout.subtotal),
        shipping_cost: String(checkout.shipping.shippingCost),
        delivery_method: checkout.deliveryMethod,
        customer_email: customerEmail,
      },
      customer: await clienteDeStripe(stripe, customerEmail, customerName, direccion.phone, address),
      shipping: address && {
        address,
        name: customerName || customerEmail,
        carrier: checkout.shipping.carrier || undefined,
        phone: direccion.phone,
      },
    });

    let pedido;
    try {
      pedido = await guardarPedidoEnEspera({
        metodo: 'card', paymentId: paymentIntent.id, referencia, checkout, customerEmail, customerName,
        shippingAddress: direccion,
      });
    } catch (e) {
      // Sin pedido no se entrega la llave para cobrar.
      await pagosStripe.anular(paymentIntent.id).catch(() => {});
      throw e;
    }

    return json({
      clientSecret: paymentIntent.client_secret,
      reference: referencia,
      orderId: pedido.orderId,
      orderNumber: pedido.orderNumber,
      total: checkout.total,
    });
  } catch (error: any) {
    if (error instanceof CheckoutError) return json({ error: error.message }, error.status);
    console.error('❌ Error creando PaymentIntent:', error);
    return json({ error: 'No pudimos iniciar tu pago. No se te cobró nada; intenta de nuevo.' }, 500);
  }
};
