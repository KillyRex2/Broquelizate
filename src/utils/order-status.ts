// src/utils/order-status.ts
//
// Qué significa cada estado de un pedido, en un solo lugar.
//
// Un pedido se crea ANTES de pagarse (ver mercadopago-orders), así que estar en
// la tabla no lo hace una venta. Cada pantalla lo decidía por su cuenta y casi
// todas se equivocaban: el panel sumaba como ingreso los pedidos sin pagar y
// hasta los cancelados, y "Por enviar" mostraba un voucher de OXXO sin pagar
// igual que una compra lista para mandarse.
//
// Este archivo se carga en el servidor y en el navegador: sin imports de Astro.

/** Se empezó a pagar y no ha entrado el dinero. */
export const SIN_PAGAR: string[] = ['pending', 'rejected'];

/** No cuentan como venta: ni ingresos, ni ganancia, ni piezas vendidas. */
export const NO_ES_VENTA: string[] = [...SIN_PAGAR, 'cancelled'];

const incluye = (lista: string[], estado: unknown) => lista.includes(String(estado));

export const estaSinPagar = (estado: string | null | undefined): boolean => incluye(SIN_PAGAR, estado);
export const esVenta = (estado: string | null | undefined): boolean => !incluye(NO_ES_VENTA, estado);

/**
 * Qué pasa con las piezas al cambiar el estado a mano: +1 vuelven al almacén,
 * -1 salen, 0 no se mueven.
 *
 * El inventario se descuenta al pagarse, así que lo tiene tomado justo lo que
 * cuenta como venta. Antes solo se miraba si entraba o salía de 'cancelled', y
 * marcar como pagado uno pendiente (una transferencia) no descontaba nada.
 */
export const movimientoPorEstado = (antes: string, despues: string): 1 | -1 | 0 => {
  const tenia = esVenta(antes), tendra = esVenta(despues);
  return tenia === tendra ? 0 : tenia ? 1 : -1;
};

const ETIQUETAS: Record<string, string> = {
  pending: 'Sin pagar',
  rejected: 'Pago rechazado',
  paid: 'Pagado',
  processing: 'En proceso',
  shipped: 'Enviado',
  delivered: 'Entregado',
  completed: 'Completado',
  cancelled: 'Cancelado',
};

export const etiquetaDeEstado = (estado: string | null | undefined): string =>
  ETIQUETAS[String(estado)] ?? String(estado ?? '');
