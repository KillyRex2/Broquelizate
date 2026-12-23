// ============================================================
// src/utils/mercadopago-orders.ts
//
// El pedido se crea ANTES de mandar al cliente a pagar, con
// status 'pending' y el externalReference guardado. Después,
// quien confirme (webhook o página de retorno) solo lo marca
// como pagado.
//
// Por qué así:
//   · OXXO y SPEI se pagan horas o días después. Con el modelo
//     anterior (crear el pedido al volver), ese dinero entraba
//     sin pedido asociado.
//   · Si el cliente cierra la pestaña tras pagar, igual queda.
//   · La confirmación es idempotente: webhook y retorno pueden
//     llegar los dos y no se duplica nada.
// ============================================================

import { and, db, eq, inArray, Product, orders, order_items } from 'astro:db';
import { normalizeAdHoc, adHocTotal, type PosAdHocItem } from './pos-adhoc';
import type { DeliveryMethod } from '@/utils/store';
import { parseCustomizationFields, getCustomizationExtra } from '@/utils/customization';
import { dayKey } from '@/utils/datetime';
import { loadVariantCatalog, requiresVariant, resolveVariant } from '@/utils/variant-selection';

export interface IncomingItem {
  productId: string;
  quantity: number;
  combinationId?: string | null;
  /** Productos de un solo grupo de variantes: id de ProductVariant (precio base + ajuste) */
  variantId?: string | null;
  variantCombination?: unknown;
  variantSku?: string | null;
  customizationData?: unknown;
  /** Imagen para grabar. El ticket y el detalle del pedido la leen de aquí. */
  engraving?: unknown;
}

export interface PricedItem extends IncomingItem {
  name: string;
  unitPrice: number;
  lineTotal: number;
}

/**
 * libSQL (Turso) solo acepta string | number | bigint | boolean | null | Uint8Array.
 * Un `undefined` o un objeto suelto revientan con "Unsupported type of value",
 * y el error no dice qué columna fue. Por eso todo pasa por aquí antes de insertar.
 */
const toText = (v: unknown): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return null;
  }
};

const toNum = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/**
 * Recalcula precios desde la base. NUNCA se confía en el precio
 * que manda el navegador: es lo primero que se manipula.
 *
 * `exigirVariante`: rechaza un producto con variantes si no se sabe cuál es. Va
 * en la tienda ANTES de cobrar. No va en el mostrador, ni al registrar un pedido
 * que ya se pagó: ahí rechazar sería quedarse con el dinero y sin el pedido.
 */
export async function priceItems(
  items: IncomingItem[],
  { exigirVariante = false }: { exigirVariante?: boolean } = {}
): Promise<PricedItem[]> {
  if (!Array.isArray(items) || items.length === 0) throw new Error('El carrito está vacío');

  const productIds = [...new Set(items.map(i => i.productId).filter(Boolean))];
  if (productIds.length === 0) throw new Error('Los productos del carrito no son válidos');

  const [products, catalog] = await Promise.all([
    db.select().from(Product).where(inArray(Product.id, productIds)),
    loadVariantCatalog(productIds),
  ]);

  const productById = new Map(products.map(p => [p.id, p]));

  return items.map(item => {
    const product = productById.get(item.productId);
    if (!product) throw new Error(`Producto no encontrado: ${item.productId}`);
    if ((product as any).isDeleted) throw new Error(`Producto no disponible: ${product.name}`);

    const qty = Math.max(1, Math.floor(toNum(item.quantity, 1)));

    // Con variantes el precio lo manda la elegida, no el producto.
    const elegida = resolveVariant(item, toNum(product.price), catalog);
    if (!elegida && exigirVariante && product.hasVariants && requiresVariant(product.id, catalog)) {
      throw new Error(`"${product.name}": la opción que elegiste ya no está disponible. Quítalo del carrito y elígela de nuevo.`);
    }
    const basePrice = elegida ? elegida.unitPrice : toNum(product.price);

    // Personalización con costo (número de piezas/dijes). La configuración
    // y el precio por pieza salen de la base; del navegador solo se toma
    // cuántas piezas eligió.
    const custom = getCustomizationExtra(
      parseCustomizationFields((product as any).customizationFields),
      item.customizationData
    );
    if (custom.error) throw new Error(`${product.name}: ${custom.error}`);
    const unitPrice = basePrice + custom.extra;

    // 💡 Cuando entre el sistema de ofertas, el descuento se aplica aquí:
    //    const { price: unitPrice } = getPrice({ price: basePrice, ...product });
    //    y todo el sitio (tienda, POS, MP) lo hereda sin más cambios.

    if (unitPrice <= 0) throw new Error(`Precio inválido para ${product.name}`);

    return {
      ...item,
      // Solo las combinaciones van a order_items.variantCombinationId (tiene FK)
      combinationId: elegida?.kind === 'combination' ? elegida.id : null,
      variantId: elegida?.kind === 'variant' ? elegida.id : null,
      // El texto sale de la base, no del navegador. De una variante suelta es lo
      // único que el pedido guarda, y con él se encuentra su existencia.
      variantCombination: elegida ? elegida.label : item.variantCombination,
      quantity: qty,
      name: product.name,
      unitPrice,
      lineTotal: unitPrice * qty,
    };
  });
}

function makeOrderNumber(prefijo: string): string {
  // El sello lleva el día del negocio: con la fecha del servidor (UTC), los
  // pedidos de la tarde salían numerados con el día siguiente.
  const stamp = dayKey().replace(/-/g, '');
  const rand = Math.random().toString(36).slice(2, 7).toUpperCase();
  return `${prefijo}-${stamp}-${rand}`;
}

interface CreatePendingArgs {
  externalReference: string;
  items: PricedItem[];
  shippingCost: number;
  customerEmail: string;
  customerName: string;
  shippingAddress: Record<string, unknown>;
  shippingInfo: Record<string, unknown> | null;
  clientId?: number | null;
  /** 'online' (tienda) | 'pos' (mostrador) */
  channel?: 'online' | 'pos';
  /** 'delivery' (paquetería) | 'pickup' (recoger en tienda) */
  deliveryMethod?: DeliveryMethod;
  /**
   * Productos momentáneos del mostrador: lo que se vende sin estar en el
   * catálogo. Suman al total y se guardan junto a la dirección, no en
   * order_items, porque esa tabla exige productId con llave foránea a
   * Product. Mismo sitio y mismo formato que en /api/create-order, para que
   * el detalle del pedido y el ticket los encuentren igual vengan por donde
   * vengan.
   */
  adHocItems?: PosAdHocItem[];
  /** Por defecto, Mercado Pago. 'card' y 'paypal' vienen de utils/cobros. */
  paymentMethod?: string;
  /** Id del pago en el proveedor, si ya existe al crear el pedido. */
  paymentId?: string;
}

/** Crea el pedido en estado pendiente y devuelve sus totales */
export async function createPendingOrder(args: CreatePendingArgs) {
  const adHocItems = normalizeAdHoc(args.adHocItems ?? []);
  const subtotalCatalogo = args.items.reduce((s, i) => s + i.lineTotal, 0);
  // Los momentáneos entran en el subtotal: son artículos de la venta, no un
  // cargo. Si no sumaran aquí, el pedido quedaría guardado por menos de lo
  // que se le cobra al cliente en Mercado Pago.
  const subtotal = Math.round((subtotalCatalogo + adHocTotal(adHocItems)) * 100) / 100;
  const shippingCost = Math.max(0, toNum(args.shippingCost));
  const total = subtotal + shippingCost;

  const orderId = crypto.randomUUID();
  const orderNumber = makeOrderNumber(args.paymentMethod ? 'ORD' : 'MP');

  const orderRow = {
    id: orderId,
    orderNumber,
    customerEmail: String(args.customerEmail),
    shippingAddress: JSON.stringify({
      ...(args.shippingAddress ?? {}),
      ...(adHocItems.length ? { adHocItems } : {}),
    }),
    subtotal: toNum(subtotal),
    tax: 0,
    total: toNum(total),
    paymentMethod: args.paymentMethod ?? (args.channel === 'pos' ? 'mercadopago-pos' : 'mercadopago'),
    paymentId: args.paymentId ?? null,
    status: 'pending',
    createdAt: new Date(),
    clientId: args.clientId != null ? toNum(args.clientId) : null,
    shippingCost: toNum(shippingCost),
    externalReference: String(args.externalReference),
    deliveryMethod: args.deliveryMethod === 'pickup' ? 'pickup' : 'delivery',
    // Paquetería que eligió el cliente (la guía real se genera después desde el admin)
    carrier: args.deliveryMethod === 'pickup' ? null : toText(args.shippingInfo?.carrier),
    shippingService: args.deliveryMethod === 'pickup' ? 'Recoger en tienda' : toText(args.shippingInfo?.service),
  };

  try {
    await db.insert(orders).values(orderRow as any);
  } catch (e) {
    console.error('❌ INSERT orders falló. Fila:', orderRow);
    throw e;
  }

  const itemRows = args.items.map(i => ({
    id: crypto.randomUUID(),
    orderId,
    productId: String(i.productId),
    productName: String(i.name),
    quantity: toNum(i.quantity, 1),
    price: toNum(i.unitPrice),
    subtotal: toNum(i.lineTotal),
    variantCombinationId: i.combinationId ? String(i.combinationId) : null,
    variantDescription: toText(i.variantCombination),
    customizationData: toText(i.customizationData),
    engraving: toText(i.engraving),
  }));

  try {
    await db.insert(order_items).values(itemRows as any);
  } catch (e) {
    console.error('❌ INSERT order_items falló. Filas:', itemRows);
    // El pedido ya se insertó: sin items queda huérfano, así que se limpia.
    await db.delete(orders).where(eq(orders.id, orderId)).catch(() => {});
    throw e;
  }

  return { orderId, orderNumber, subtotal, shippingCost, total };
}

/**
 * Marca el pedido como pagado, descuenta stock y avisa por correo.
 *
 * Pueden llamarla el webhook, la página de retorno y la revisión de pendientes,
 * incluso a la vez, y Mercado Pago repite sus avisos durante días. Solo la
 * PRIMERA hace el trabajo: el cambio a 'paid' lleva su condición en el mismo
 * UPDATE, así que de dos llamadas simultáneas una lo consigue y la otra no.
 *
 * Antes se leía el estado y se escribía después, y solo se comparaba con 'paid'.
 * Dos avisos a la vez descontaban doble. Y un aviso repetido sobre un pedido que
 * ya estaba en preparación o enviado lo regresaba a 'paid', volvía a descontar
 * su inventario y le mandaba otra confirmación a la clienta.
 *
 * Quien llama tiene que haber comprobado ANTES con el proveedor (Mercado Pago,
 * Stripe o PayPal) que el pago está aprobado y es de este pedido.
 */
export async function confirmOrderByReference(externalReference: string, paymentId?: string | number, siteUrl?: string) {
  const [order] = await db.select().from(orders).where(eq(orders.externalReference, externalReference));
  if (!order) return { ok: false, reason: 'not_found' as const };

  // 'rejected' también se puede pagar: es una tarjeta que no pasó, y en el mismo
  // Mercado Pago la clienta puede intentar con otra. Antes ese segundo pago, ya
  // cobrado, se trataba como el de un pedido cancelado: ni correo, ni stock, ni
  // señal en el panel.
  const confirmados = await db
    .update(orders)
    // El id de pago va en paymentId. Antes se guardaba en labelId, que es de la guía de Envia.
    .set({ status: 'paid', paymentId: paymentId != null ? String(paymentId) : order.paymentId, updatedAt: new Date() } as any)
    .where(and(eq(orders.id, order.id), inArray(orders.status, ['pending', 'rejected'])))
    .returning({ id: orders.id });

  if (confirmados.length === 0) {
    const [actual] = await db
      .select({ status: orders.status, paymentId: orders.paymentId })
      .from(orders)
      .where(eq(orders.id, order.id));

    if (actual?.status !== 'cancelled') {
      return { ok: true, alreadyPaid: true, orderId: order.id, orderNumber: order.orderNumber };
    }

    // Cancelada: NO se confirma sola ni se descuenta stock.
    //
    // Antes un cobro que el cajero había cancelado se confirmaba igual al
    // llegar el webhook y descontaba el inventario de una venta que nunca
    // ocurrió. Ese era el bug reportado: "agrego productos, cancelo, y se
    // descuentan de todas formas".
    //
    // Si de verdad llegó un pago, no se pierde: se guarda el paymentId como
    // rastro y se registra en consola. Una orden cancelada CON paymentId es la
    // señal de que hay que revisarla a mano, cobro en Mercado Pago incluido.
    console.error('⚠️ Llegó un pago para un pedido cancelado — revisar a mano', {
      externalReference,
      paymentId,
      orderNumber: order.orderNumber,
    });
    if (paymentId != null && !actual.paymentId) {
      await db.update(orders)
        .set({ paymentId: String(paymentId), updatedAt: new Date() } as any)
        .where(eq(orders.id, order.id));
    }
    return { ok: false, reason: 'cancelled' as const, orderId: order.id, orderNumber: order.orderNumber };
  }

  // De aquí en adelante el pedido está pagado y esto corre una sola vez, así que
  // nada puede cortarlo a la mitad: antes, si faltaba una pieza, el descuento
  // lanzaba un error y ni la clienta ni la tienda se enteraban de la venta.
  const { descontarPedidoPagado } = await import('@/utils/stock');
  const avisos = await descontarPedidoPagado(order.id);

  // El mostrador no manda nada: ahí el correo del pedido es el de la cuenta
  // admin, no el del comprador.
  const { notificarCompra } = await import('@/utils/order-emails');
  await notificarCompra({
    orderId: order.id,
    siteUrl: import.meta.env.PUBLIC_SITE_URL || siteUrl,
    esMostrador: order.paymentMethod === 'mercadopago-pos',
    avisos,
  });

  return { ok: true, alreadyPaid: false, orderId: order.id, orderNumber: order.orderNumber };
}

/** Para pagos rechazados o cancelados */
export async function failOrderByReference(externalReference: string, status: 'rejected' | 'cancelled') {
  // Solo si sigue sin pagarse. Se comparaba nada más con 'paid', así que el aviso
  // de un voucher vencido, que llega días después, cancelaba un pedido que la
  // clienta ya había pagado con tarjeta y que estaba enviado.
  await db.update(orders)
    .set({ status, updatedAt: new Date() } as any)
    .where(and(eq(orders.externalReference, externalReference), inArray(orders.status, ['pending', 'rejected'])));
}

/**
 * Anota el pago en curso de un pedido que sigue pendiente.
 *
 * No cambia el estado: el pedido sigue 'pending' hasta que se pague. Lo que
 * deja es el rastro de que ese pendiente tiene un pago REAL detrás —un
 * voucher de OXXO, una transferencia en camino, un pago bajo revisión—, para
 * distinguirlo del pendiente de alguien que abandonó el checkout y por el que
 * Mercado Pago nunca mandará nada.
 *
 * No pisa un paymentId ya guardado ni toca un pedido que haya salido de
 * 'pending': si ya se pagó o se canceló, este dato llega tarde y lo único que
 * haría es confundir.
 */
export async function anotarPagoEnCurso(externalReference: string, paymentId?: string | number) {
  if (paymentId == null) return;
  const [order] = await db.select().from(orders).where(eq(orders.externalReference, externalReference));
  if (!order || order.status !== 'pending' || order.paymentId) return;
  await db.update(orders)
    .set({ paymentId: String(paymentId), updatedAt: new Date() } as any)
    .where(eq(orders.id, order.id));
}

/** Consulta de estado, para que el POS haga polling */
export async function getOrderStatusByReference(externalReference: string) {
  const [order] = await db
    .select({ id: orders.id, orderNumber: orders.orderNumber, status: orders.status, total: orders.total })
    .from(orders)
    .where(eq(orders.externalReference, externalReference));
  return order ?? null;
}