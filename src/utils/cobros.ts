// src/utils/cobros.ts
//
// Pagos con tarjeta (Stripe) y PayPal en la tienda en línea.
//
// ── Qué pasaba ──
//
// Primero se cobraba y DESPUÉS el navegador le pedía al servidor que registrara
// el pedido. Si entre una cosa y la otra se cerraba la pestaña, se iba la señal
// o fallaba el registro, el dinero ya estaba cobrado y no existía pedido: nadie
// se enteraba. Y a la clienta le salía "Error en el pago", así que volvía a pagar.
//
// ── Qué pasa ahora ──
//
// Igual que con Mercado Pago: el pedido se guarda como 'pending' ANTES de cobrar
// y confirmarlo es solo marcarlo como pagado. Lo confirma el primero que llegue:
//
//   · la página de "gracias por tu compra" (tarjeta) o la captura (PayPal)
//   · el webhook de Stripe, aunque la clienta haya cerrado todo
//   · la revisión de pendientes, al abrir Ventas en el panel
//
// Los tres le preguntan al proveedor y terminan en confirmOrderByReference, que
// solo hace el trabajo una vez.
import { and, db, eq, inArray, lt, orders, order_items } from 'astro:db';
import { AMOUNT_TOLERANCE, CheckoutError, type CheckoutQuote } from './checkout';
import { confirmOrderByReference, createPendingOrder } from './mercadopago-orders';
import { estaSinPagar, esVenta, SIN_PAGAR } from './order-status';
import { pagosPaypal } from './paypal';
import { pagosStripe } from './stripe';

export type MetodoDeCobro = 'card' | 'paypal';
const METODOS: MetodoDeCobro[] = ['card', 'paypal'];

export interface PagoConsultado {
  /** 'en-proceso': el banco o PayPal todavía no deciden. No se cancela ni se da por pagado. */
  estado: 'pagado' | 'en-proceso' | 'sin-pagar';
  /** En pesos. 0 si no está pagado. */
  monto: number;
}

const proveedor = (metodo: string) => (metodo === 'paypal' ? pagosPaypal : pagosStripe);

type Pedido = typeof orders.$inferSelect;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const UN_DIA = 24 * 60 * 60 * 1000;

/** El pedido que espera ese pago, o null. */
export async function pedidoDelPago(metodo: MetodoDeCobro, paymentId: string): Promise<Pedido | null> {
  if (!paymentId) return null;
  const [pedido] = await db.select().from(orders)
    .where(and(eq(orders.paymentId, paymentId), eq(orders.paymentMethod, metodo)));
  return pedido ?? null;
}

export type ResultadoDeCobro = 'pagado' | 'en-proceso' | 'sin-pagar' | 'por-revisar';

/**
 * Marca el pedido como pagado si el pago lo respalda. Repetirlo no hace nada.
 *
 * `pago` tiene que venir del proveedor: consultado con la credencial del
 * servidor, o de un webhook con la firma ya verificada.
 */
export async function aplicarPago(pedido: Pedido, pago: PagoConsultado, siteUrl?: string): Promise<ResultadoDeCobro> {
  if (esVenta(pedido.status)) return 'pagado';
  if (pago.estado !== 'pagado') return pago.estado;

  if (pago.monto + AMOUNT_TOLERANCE < pedido.total) {
    console.error('❌ Pagaron menos que el total del pedido: revisar a mano', {
      pedido: pedido.orderNumber, pago: pedido.paymentId, pagado: pago.monto, total: pedido.total,
    });
    return 'por-revisar';
  }

  const r = await confirmOrderByReference(pedido.externalReference!, pedido.paymentId ?? undefined, siteUrl);
  return r.ok ? 'pagado' : 'por-revisar';
}

/** Le pregunta al proveedor por el pago de un pedido y lo aplica. */
export async function revisarPago(pedido: Pedido, siteUrl?: string): Promise<ResultadoDeCobro> {
  if (esVenta(pedido.status)) return 'pagado';
  if (!pedido.paymentId) return 'sin-pagar';
  return aplicarPago(pedido, await proveedor(pedido.paymentMethod).consultar(pedido.paymentId), siteUrl);
}

/**
 * Para la página del pedido: si es de tarjeta o PayPal y sigue pendiente,
 * intenta confirmarlo antes de enseñarlo. Nunca lanza: si el proveedor no
 * contesta, la página dice que se está confirmando y lo hace el webhook.
 *
 * Devuelve null cuando no había nada que confirmar.
 */
export async function confirmarAlVolver(orderId: string, siteUrl?: string): Promise<ResultadoDeCobro | null> {
  try {
    const [pedido] = await db.select().from(orders).where(eq(orders.id, orderId));
    if (!pedido || !estaSinPagar(pedido.status) || !METODOS.includes(pedido.paymentMethod as MetodoDeCobro)) return null;
    return await revisarPago(pedido, siteUrl);
  } catch (e) {
    console.error('⚠️ No se pudo verificar el pago al volver; lo confirmará el webhook.', orderId, e);
    return 'en-proceso';
  }
}

// ── Empezar a cobrar ─────────────────────────────────────────

/**
 * Qué pasó con el intento anterior de esta misma compra.
 *
 * El navegador guarda la referencia de su último intento y la manda en el
 * siguiente. Si aquel sí se cobró —se pagó pero la respuesta nunca llegó—, se
 * devuelve ese pedido y NO se cobra otra vez. Si no, se anula para que no pueda
 * pagarse después, y se borra: una tarjeta rechazada no es un pedido.
 */
export async function cerrarIntentoAnterior(referencia: unknown, total: number, siteUrl?: string): Promise<Pedido | null> {
  if (typeof referencia !== 'string' || !UUID.test(referencia)) return null;

  const buscar = async () => (await db.select().from(orders)
    .where(and(eq(orders.externalReference, referencia), inArray(orders.paymentMethod, METODOS))))[0];

  const previo = await buscar();
  if (!previo || previo.status === 'cancelled') return null;

  if (estaSinPagar(previo.status)) {
    let resultado: ResultadoDeCobro;
    try {
      resultado = await revisarPago(previo, siteUrl);
      if (resultado === 'sin-pagar' && previo.paymentId) await proveedor(previo.paymentMethod).anular(previo.paymentId);
    } catch (e) {
      // Sin saber si ya se cobró, no se vuelve a cobrar.
      console.error('❌ No se pudo revisar el intento anterior:', previo.orderNumber, e);
      throw new CheckoutError('No pudimos revisar tu intento de pago anterior. Espera un momento y vuelve a intentar.', 503);
    }
    if (resultado === 'en-proceso' || resultado === 'por-revisar') {
      throw new CheckoutError('Tu pago anterior todavía se está procesando. No vuelvas a pagar: te avisaremos por correo en cuanto se confirme.', 409);
    }
    if (resultado === 'sin-pagar') {
      // La condición va en el UPDATE: si el webhook lo confirmó en este instante,
      // no se toca y se devuelve como pagado.
      const [cerrado] = await db.update(orders)
        .set({ status: 'cancelled', updatedAt: new Date() } as any)
        .where(and(eq(orders.id, previo.id), inArray(orders.status, SIN_PAGAR)))
        .returning({ id: orders.id });
      if (cerrado) {
        await db.delete(order_items).where(eq(order_items.orderId, previo.id));
        await db.delete(orders).where(eq(orders.id, previo.id));
        return null;
      }
    }
  }

  // Ya está pagado. Si el carrito de ahora es otro, es otra compra.
  const reciente = Date.now() - new Date(previo.createdAt).getTime() < UN_DIA;
  return reciente && Math.abs(previo.total - total) <= AMOUNT_TOLERANCE ? previo : null;
}

const CAMPOS_DE_DIRECCION = [
  'name', 'pickupName', 'streetAddress', 'neighborhood', 'city', 'state', 'postalCode', 'country', 'phone', 'deliveryNotes',
] as const;

/**
 * La dirección que escribió la clienta, solo con los campos que existen.
 *
 * El detalle del pedido y el ticket leen también de aquí los cargos y productos
 * momentáneos del mostrador, así que guardar lo que mande el navegador tal cual
 * dejaba agregarle renglones inventados a un pedido en línea.
 */
export function limpiarDireccion(direccion: unknown, nombre?: string): Record<string, string> {
  const origen = (direccion && typeof direccion === 'object' ? direccion : {}) as Record<string, unknown>;
  const limpia: Record<string, string> = {};
  for (const campo of CAMPOS_DE_DIRECCION) {
    const valor = origen[campo];
    if (typeof valor === 'string' && valor.trim()) limpia[campo] = valor.trim().slice(0, 500);
  }
  if (!limpia.name && nombre?.trim()) limpia.name = nombre.trim().slice(0, 200);
  return limpia;
}

/** Guarda el pedido en espera de ese pago. Va después de crear el pago y ANTES de dejar pagar. */
export const guardarPedidoEnEspera = (args: {
  metodo: MetodoDeCobro;
  paymentId: string;
  referencia: string;
  checkout: CheckoutQuote;
  customerEmail: string;
  customerName: string;
  shippingAddress: unknown;
}) => createPendingOrder({
  externalReference: args.referencia,
  paymentMethod: args.metodo,
  paymentId: args.paymentId,
  items: args.checkout.items,
  shippingCost: args.checkout.shipping.shippingCost,
  customerEmail: args.customerEmail,
  customerName: args.customerName,
  shippingAddress: limpiarDireccion(args.shippingAddress, args.customerName),
  shippingInfo: { carrier: args.checkout.shipping.carrier, service: args.checkout.shipping.service },
  deliveryMethod: args.checkout.deliveryMethod,
});

// ── Pendientes ───────────────────────────────────────────────

/** Antes de esto puede haber alguien escribiendo su tarjeta. */
const MIRAR_DESPUES_DE = 5 * 60 * 1000;
/** Después de esto, si no se ha pagado, ya no se va a pagar. */
const CERRAR_DESPUES_DE = 2 * 60 * 60 * 1000;
const MAXIMO_POR_PASADA = 15;

/**
 * Última red: resuelve los pedidos de tarjeta y PayPal que siguen pendientes.
 *
 * Rescata los que sí se pagaron (webhook sin configurar o perdido) y cierra los
 * abandonados. Ante la duda no se cancela: si el proveedor no contesta, el
 * pedido se queda igual para la siguiente pasada.
 */
export async function resolverCobrosPendientes(siteUrl?: string) {
  const resumen = { revisados: 0, confirmados: 0, enEspera: 0, cancelados: 0, omitidos: 0 };
  const pendientes = await db.select().from(orders)
    .where(and(
      eq(orders.status, 'pending'),
      inArray(orders.paymentMethod, METODOS),
      lt(orders.createdAt, new Date(Date.now() - MIRAR_DESPUES_DE)),
    ))
    .orderBy(orders.createdAt)
    .limit(MAXIMO_POR_PASADA);

  for (const pedido of pendientes) {
    resumen.revisados++;
    try {
      const resultado = await revisarPago(pedido, siteUrl);
      if (resultado === 'pagado') {
        console.warn(`💰 ${pedido.orderNumber}: estaba pagado y sin registrar. Se confirmó.`);
        resumen.confirmados++;
      } else if (resultado === 'sin-pagar' && Date.now() - new Date(pedido.createdAt).getTime() > CERRAR_DESPUES_DE) {
        // Primero se anula el pago: si no se puede, el pedido sigue abierto.
        if (pedido.paymentId) await proveedor(pedido.paymentMethod).anular(pedido.paymentId);
        await db.update(orders)
          // Sin id de pago: así se distingue de uno que se pagó y se canceló.
          .set({ status: 'cancelled', paymentId: null, updatedAt: new Date() } as any)
          .where(and(eq(orders.id, pedido.id), eq(orders.status, 'pending')));
        resumen.cancelados++;
      } else {
        resumen.enEspera++;
      }
    } catch (e) {
      console.warn(`⚠️ ${pedido.orderNumber}: no se pudo consultar su pago; se deja igual.`, e);
      resumen.omitidos++;
    }
  }
  return resumen;
}
