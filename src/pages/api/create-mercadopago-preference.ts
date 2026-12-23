// ============================================================
// src/pages/api/create-mercadopago-preference.ts
//
// Cambios frente a la versión anterior:
//   1. Los precios se recalculan desde la base. El navegador ya
//      no decide cuánto se cobra.
//   2. El pedido se crea como 'pending' antes de redirigir, con
//      su externalReference. Así el webhook puede confirmarlo
//      aunque el cliente nunca regrese al sitio.
//   3. Sirve igual para la tienda y para el POS (channel).
// ============================================================

import type { APIRoute } from 'astro';
import { MercadoPagoConfig, Preference } from 'mercadopago';
import { priceItems, createPendingOrder, type IncomingItem } from '@/utils/mercadopago-orders';
import { normalizeAdHoc, adHocTotal, type PosAdHocItem } from '@/utils/pos-adhoc';
import { chargedShipping } from '@/utils/shipping';
import { CheckoutError, resolveShipping } from '@/utils/checkout';
import { limpiarDireccion } from '@/utils/cobros';
import { STORE_PICKUP, normalizeDeliveryMethod } from '@/utils/store';

interface PreferenceRequest {
  products: Array<IncomingItem & { name?: string; image?: string }>;
  shippingCost?: number;
  customerEmail: string;
  customerName?: string;
  phone?: string;
  shippingAddress?: Record<string, unknown>;
  shippingInfo?: Record<string, unknown> | null;
  clientId?: number | null;
  channel?: 'online' | 'pos';
  /** 'delivery' | 'pickup'. Solo aplica a la tienda online. */
  deliveryMethod?: string;
  /** Productos momentáneos del mostrador. Solo se aceptan de un admin. */
  adHocItems?: PosAdHocItem[];
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

export const POST: APIRoute = async ({ request, locals }) => {
  const accessToken = import.meta.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!accessToken) {
    console.error('❌ MERCADOPAGO_ACCESS_TOKEN no está configurada');
    return json({ error: 'Mercado Pago no está configurado correctamente' }, 500);
  }

  const rawSiteUrl =
    import.meta.env.PUBLIC_SITE_URL || process.env.PUBLIC_SITE_URL || new URL(request.url).origin;
  const siteUrl = rawSiteUrl.replace(/\/+$/, '');
  const isLocal = /localhost|127\.0\.0\.1/.test(siteUrl);

  const client = new MercadoPagoConfig({ accessToken, options: { timeout: 8000 } });

  try {
    const body: PreferenceRequest = await request.json();
    const channel = body.channel === 'pos' ? 'pos' : 'online';
    const deliveryMethod = channel === 'online' ? normalizeDeliveryMethod(body.deliveryMethod) : 'delivery';
    if (deliveryMethod === 'pickup' && !STORE_PICKUP.enabled) {
      return json({ error: 'Recoger en tienda no está disponible por ahora.' }, 400);
    }

    // Productos momentáneos: lo que se vende sin estar en el catálogo.
    //
    // Solo de un admin y solo por el canal de mostrador. Importa ser estricto:
    // este endpoint NO tiene sesión obligatoria —lo usa también la tienda
    // pública— y sus precios los escribe quien hace la petición. Para el
    // catálogo da igual, porque priceItems los relee de la base; aquí no hay
    // base que consultar, así que la única defensa es quién pregunta.
    const esAdmin = Boolean((locals as any)?.isAdmin);
    const adHocItems = esAdmin && channel === 'pos' ? normalizeAdHoc(body.adHocItems) : [];
    const adHocSum = adHocTotal(adHocItems);

    const catalogo = Array.isArray(body.products) ? body.products : [];
    if (catalogo.length === 0 && adHocItems.length === 0) {
      return json({ error: 'No hay productos en el carrito' }, 400);
    }
    body.products = catalogo;
    if (!body.customerEmail) {
      return json({ error: 'El email del cliente es requerido' }, 400);
    }

    // ── 1. Precios reales, desde la base ──
    const priced = await priceItems(body.products, { exigirVariante: channel === 'online' });

    // Sin existencias no se crea el pedido ni se cobra.
    // En el POS no aplica: la pieza ya está en la mano del cliente.
    if (channel === 'online') {
      const { assertAvailable } = await import('@/utils/stock');
      await assertAvailable(priced.map(p => ({
        productId: p.productId,
        quantity: p.quantity,
        combinationId: p.combinationId ?? null,
        variantId: p.variantId ?? null,
      })));
    }

    const subtotal = Math.round((priced.reduce((s, i) => s + i.lineTotal, 0) + adHocSum) * 100) / 100;

    // Envío: en la tienda online sale de la cotización guardada en el servidor
    // (quoteId + paquetería), nunca del monto que manda el navegador.
    // Recoger en tienda no cobra envío.
    let shippingCost = 0;
    let shippingInfo: Record<string, unknown> | null = body.shippingInfo ?? null;
    if (channel === 'online' && deliveryMethod === 'delivery') {
      const resolved = await resolveShipping({
        subtotal,
        itemsCount: priced.reduce((s, i) => s + i.quantity, 0),
        selection: body.shippingInfo as any,
        destinationPostalCode: String((body.shippingAddress as any)?.postalCode ?? ''),
      });
      shippingCost = resolved.shippingCost;
      shippingInfo = {
        ...(body.shippingInfo ?? {}),
        carrier: resolved.carrier,
        service: resolved.service,
        price: resolved.shippingCost,
        deliveryDays: resolved.deliveryDays,
      };
    } else if (channel === 'pos') {
      shippingCost = chargedShipping(subtotal, Number(body.shippingCost) || 0);
    }

    const total = subtotal + shippingCost;

    if (total <= 0) return json({ error: 'El total debe ser mayor a 0' }, 400);

    // ── 2. Pedido pendiente ──
    const externalReference = crypto.randomUUID();

    const order = await createPendingOrder({
      externalReference,
      items: priced,
      adHocItems,
      shippingCost,
      customerEmail: body.customerEmail,
      customerName: body.customerName || body.customerEmail,
      // En el mostrador la dirección lleva además los cargos extra de la venta.
      shippingAddress: channel === 'online'
        ? limpiarDireccion(body.shippingAddress, body.customerName)
        : body.shippingAddress ?? {},
      shippingInfo,
      clientId: body.clientId ?? null,
      channel,
      deliveryMethod,
    });

    // ── 3. Preferencia ──
    const imageByProduct = new Map(
      body.products.map(p => [p.productId, (p as any).image as string | undefined])
    );

    const items = [
      ...priced.map(p => ({
        id: p.productId,
        title: (p.name || 'Producto').substring(0, 250),
        description: p.variantCombination ? String(p.variantCombination).substring(0, 250) : undefined,
        picture_url: imageByProduct.get(p.productId) || undefined,
        category_id: 'fashion',
        quantity: p.quantity,
        currency_id: 'MXN',
        unit_price: p.unitPrice,
      })),
      // Los momentáneos van en la MISMA lista de Mercado Pago. Es lo que de
      // verdad se le cobra al cliente: si se quedaran fuera, el pedido se
      // guardaría con su importe incluido pero el QR cobraría solo el
      // catálogo, y la tienda entregaría una pieza sin haberla cobrado.
      ...adHocItems.map((x, i) => ({
        id: `adhoc-${i}`,
        title: x.name.substring(0, 250),
        category_id: 'fashion',
        quantity: x.quantity,
        currency_id: 'MXN',
        unit_price: x.price,
      })),
    ];

    // En el POS el cliente escanea un QR: al terminar debe caer en una
    // página simple de "listo", no en el checkout de la tienda.
    const backBase = channel === 'pos' ? `${siteUrl}/pago-listo` : `${siteUrl}/order-success`;

    const result = await new Preference(client).create({
      body: {
        items,
        shipments:
          shippingCost > 0 ? { cost: shippingCost, mode: 'not_specified' } : undefined,
        payer: {
          name: body.customerName || undefined,
          email: body.customerEmail,
          phone: body.phone ? { number: String(body.phone) } : undefined,
        },
        back_urls: {
          success: backBase,
          pending: backBase,
          failure: channel === 'pos' ? backBase : `${siteUrl}/checkout?mp=failure`,
        },
        ...(isLocal ? {} : { auto_return: 'approved' }),
        external_reference: externalReference,
        notification_url: `${siteUrl}/api/mercadopago-webhook`,
        statement_descriptor: 'BROQUELIZATE',
        metadata: {
          external_reference: externalReference,
          order_id: order.orderId,
          order_number: order.orderNumber,
          channel,
          delivery_method: deliveryMethod,
        },
      },
    });

    console.log('✅ Preference creada:', {
      id: result.id,
      externalReference,
      orderNumber: order.orderNumber,
      total,
    });

    return json({
      id: result.id,
      initPoint: result.init_point,
      sandboxInitPoint: result.sandbox_init_point,
      externalReference,
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      total,
    });
  } catch (error: any) {
    if (error instanceof CheckoutError) return json({ error: error.message }, error.status);
    console.error('❌ Error MP:', error?.message, error?.cause ?? '');
    return json({ error: error?.message || 'Error al crear la preferencia' }, 500);
  }
};