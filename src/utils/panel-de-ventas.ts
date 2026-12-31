// src/utils/panel-de-ventas.ts
//
// Lo que necesita el dashboard, en una sola lectura. Las cuentas están en ventas.ts.

import { db, orders, order_items, Client, Product, ProductImage } from 'astro:db';
import { and, desc, eq, gt, gte, inArray, notInArray, sql } from 'drizzle-orm';
import { NO_ES_VENTA } from '@/utils/order-status';
import { TZ_SQL_OFFSET, dayKey, startOfDay } from '@/utils/datetime';
import { clienteDelPedido } from '@/utils/cliente-del-pedido';
import { normalizeAdHoc } from '@/utils/pos-adhoc';
import { nombreDelMetodo } from '@/utils/ticket';
import {
  PERIODOS, cambio, mesALaFecha, piezasPorVenta, primerDiaNecesario, rangosDe, resumir, sumarDias, totalesDe,
} from '@/utils/ventas';

const RECIENTES = 8;

export async function cargarPanel(ahora = new Date()) {
  const hoy = dayKey(ahora);
  const pagado = notInArray(orders.status, NO_ES_VENTA);
  // createdAt está en UTC: sin el desfase, la venta de las 7 pm caía en el día siguiente.
  const dia = sql<string>`DATE(${orders.createdAt}, ${TZ_SQL_OFFSET})`;

  const [ventas, renglones, [historico], [clientes], [porCobrar], recientes] = await Promise.all([
    db.select({
      id: orders.id, dia, total: orders.total,
      paymentMethod: orders.paymentMethod, shippingAddress: orders.shippingAddress,
    }).from(orders).where(and(pagado, gte(orders.createdAt, startOfDay(primerDiaNecesario(hoy))))),

    db.select({
      orderId: order_items.orderId, productId: order_items.productId, productName: order_items.productName,
      quantity: order_items.quantity, subtotal: order_items.subtotal,
    }).from(order_items).innerJoin(orders, eq(order_items.orderId, orders.id))
      .where(and(pagado, gte(orders.createdAt, startOfDay(rangosDe('12m', hoy).actual.desde)))),

    db.select({
      total: sql<number>`COALESCE(SUM(${orders.total}), 0)`.mapWith(Number),
      ventas: sql<number>`COUNT(*)`.mapWith(Number),
      primera: sql<string | null>`MIN(${dia})`,
    }).from(orders).where(pagado),

    db.select({ n: sql<number>`COUNT(*)`.mapWith(Number) }).from(Client),

    db.select({ total: sql<number>`COALESCE(SUM(${Client.saldo_actual}), 0)`.mapWith(Number) })
      .from(Client).where(gt(Client.saldo_actual, 0)),

    db.select({
      id: orders.id, createdAt: orders.createdAt, total: orders.total, paymentMethod: orders.paymentMethod,
      shippingAddress: orders.shippingAddress, customerEmail: orders.customerEmail, registrado: Client.nombre,
    }).from(orders).leftJoin(Client, eq(orders.clientId, Client.id))
      .where(pagado).orderBy(desc(orders.createdAt)).limit(RECIENTES),
  ]);

  const mes = mesALaFecha(hoy);
  const esteMes = totalesDe(ventas, mes.actual);
  const mesAnterior = totalesDe(ventas, mes.anterior);
  const deUnDia = (d: string) => totalesDe(ventas, { desde: d, hasta: d });

  const resumenes = PERIODOS.map(p => resumir(p.clave, hoy, ventas, renglones, historico?.primera ?? null));

  const [fotos, piezasRecientes] = await Promise.all([
    fotosDe([...new Set(resumenes.flatMap(r => r.productos.map(p => p.productId)))]),
    recientes.length
      ? db.select({ orderId: order_items.orderId, nombre: order_items.productName })
          .from(order_items).where(inArray(order_items.orderId, recientes.map(r => r.id)))
      : [],
  ]);

  return {
    hoy,
    tarjetas: {
      hoy: deUnDia(hoy),
      ayer: deUnDia(sumarDias(hoy, -1)),
      esteMes, mesAnterior, rangoAnterior: mes.anterior,
      cambioTotal: cambio(esteMes.total, mesAnterior.total),
      cambioVentas: cambio(esteMes.ventas, mesAnterior.ventas),
      cambioPromedio: cambio(esteMes.promedio, mesAnterior.promedio),
      piezas: piezasPorVenta(ventas, renglones, mes.actual),
    },
    historico: {
      total: historico?.total ?? 0,
      ventas: historico?.ventas ?? 0,
      clientes: clientes?.n ?? 0,
      porCobrar: porCobrar?.total ?? 0,
    },
    resumenes,
    fotos,
    recientes: recientes.map(r => ({
      id: r.id,
      createdAt: r.createdAt,
      total: r.total,
      cliente: clienteDelPedido(r, r.registrado),
      metodo: nombreDelMetodo(r.paymentMethod),
      productos: [
        ...piezasRecientes.filter(p => p.orderId === r.id).map(p => p.nombre),
        ...momentaneosDe(r.shippingAddress),
      ],
    })),
  };
}

export type Panel = Awaited<ReturnType<typeof cargarPanel>>;

function momentaneosDe(shippingAddress: string): string[] {
  try { return normalizeAdHoc(JSON.parse(shippingAddress || '{}')?.adHocItems ?? []).map(i => i.name); } catch { return []; }
}

/** La portada de cada producto; si no tiene, su primera foto. */
async function fotosDe(ids: string[]): Promise<Map<string, string>> {
  const fotos = new Map<string, string>();
  if (!ids.length) return fotos;
  const filas = await db.select({
    productId: ProductImage.productId, image: ProductImage.image, id: ProductImage.id, portada: Product.coverImageId,
  }).from(ProductImage).innerJoin(Product, eq(ProductImage.productId, Product.id)).where(inArray(ProductImage.productId, ids));
  for (const f of filas) if (!fotos.has(f.productId) || f.id === f.portada) fotos.set(f.productId, f.image);
  return fotos;
}
