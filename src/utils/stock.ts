// ============================================================
// src/utils/stock.ts
//
// Política de inventario:
//
//   ONLINE  → nunca negativo. Si no hay piezas, la venta se
//             detiene ANTES de cobrar. Vender algo que no
//             existe significa devolver dinero y perder al
//             cliente.
//
//   POS     → puede quedar negativo. En mostrador la pieza ya
//             está en la mano del cliente: bloquear la venta
//             porque el sistema dice 0 sería absurdo. El
//             negativo queda como señal de que el inventario
//             está desfasado y hay que ajustarlo.
// ============================================================

import { db, eq, inArray, sql, Product, ProductVariant, ProductVariantCombination } from 'astro:db';
import { loadVariantCatalog, resolveVariant } from './variant-selection';

export interface StockItem {
  productId: string;
  quantity: number;
  /** Producto con dos grupos o más: id de ProductVariantCombination. */
  combinationId?: string | null;
  /** Producto con un solo grupo: id de ProductVariant. */
  variantId?: string | null;
}

export class InsufficientStockError extends Error {
  constructor(public readonly details: Array<{ name: string; requested: number; available: number }>) {
    const list = details.map(d => `${d.name} (pediste ${d.requested}, hay ${d.available})`).join('; ');
    super(`Sin existencias suficientes: ${list}`);
    this.name = 'InsufficientStockError';
  }
}

/**
 * Verifica disponibilidad ANTES de cobrar. Solo para ventas online.
 * Lanza InsufficientStockError con el detalle de qué falta.
 */
export async function assertAvailable(items: StockItem[]): Promise<void> {
  if (items.length === 0) return;

  const productIds = [...new Set(items.map(i => i.productId))];
  const [products, catalog] = await Promise.all([
    db
      .select({ id: Product.id, name: Product.name, stock: Product.stock })
      .from(Product)
      .where(inArray(Product.id, productIds)),
    loadVariantCatalog(productIds),
  ]);
  const productById = new Map(products.map(p => [p.id, p]));

  // Varias líneas pueden apuntar al mismo producto: se suman
  // antes de comparar, o dos líneas de 3 pasarían con stock 4.
  const needed = new Map<string, { name: string; qty: number; available: number }>();

  for (const item of items) {
    const product = productById.get(item.productId);
    if (!product) throw new Error(`Producto no encontrado: ${item.productId}`);

    const elegida = resolveVariant(item, 0, catalog);
    const key = elegida ? `${elegida.kind}:${elegida.id}` : `product:${product.id}`;

    const acc = needed.get(key);
    if (acc) acc.qty += item.quantity;
    else needed.set(key, {
      name: elegida ? `${product.name} (${elegida.label})` : product.name,
      qty: item.quantity,
      available: elegida ? elegida.stock : product.stock,
    });
  }

  const faltantes = [...needed.values()]
    .filter(n => n.qty > n.available)
    .map(n => ({ name: n.name, requested: n.qty, available: Math.max(0, n.available) }));

  if (faltantes.length > 0) throw new InsufficientStockError(faltantes);
}

// ============================================================
// Mover inventario
// ============================================================

/** Dónde vive la existencia de un renglón, y cuánto se mueve. */
interface Movimiento {
  tabla: 'combination' | 'variant' | 'product';
  id: string;
  productId: string;
  delta: number;
}

/** Una existencia que quedó por debajo de cero. */
export interface StockNegativo {
  producto: string;
  detalle: string | null;
  stock: number;
}

/**
 * Aplica los movimientos y vuelve a cuadrar cada producto con la suma de sus
 * hijos. Todo en un solo batch, que además es una transacción: o se mueve
 * completo o no se mueve nada.
 *
 * Devuelve lo que quedó en negativo, para poder avisar.
 */
async function moverStock(movimientos: Movimiento[]): Promise<StockNegativo[]> {
  if (movimientos.length === 0) return [];

  const ops: any[] = [];
  const porCombinacion = new Set<string>();
  const porVariante = new Set<string>();

  for (const m of movimientos) {
    const tabla: any = m.tabla === 'combination' ? ProductVariantCombination
      : m.tabla === 'variant' ? ProductVariant
      : Product;
    ops.push(db.update(tabla).set({ stock: sql`${tabla.stock} + ${m.delta}` } as any).where(eq(tabla.id, m.id)));
    if (m.tabla === 'combination') porCombinacion.add(m.productId);
    if (m.tabla === 'variant') porVariante.add(m.productId);
  }

  // Cuadrar el padre con sus hijos. Va al final a propósito: el batch se
  // ejecuta en orden, así que estas sumas ya leen el stock corregido.
  const cuadrar = (tabla: any, productId: string) =>
    ops.push(
      db
        .update(Product)
        .set({ stock: sql`(SELECT COALESCE(SUM(${tabla.stock}), 0) FROM ${tabla} WHERE ${tabla.productId} = ${productId})` } as any)
        .where(eq(Product.id, productId)),
    );
  for (const id of porCombinacion) cuadrar(ProductVariantCombination, id);
  for (const id of porVariante) if (!porCombinacion.has(id)) cuadrar(ProductVariant, id);

  await db.batch(ops as any);

  // Lo de arriba ya quedó hecho. Si falla la lectura del aviso no se lanza:
  // quien llama entendería que el inventario no se movió.
  try {
    return await buscarNegativos(movimientos);
  } catch (e) {
    console.error('⚠️ Inventario movido, pero no se pudo revisar si quedó en negativo:', e);
    return [];
  }
}

/** De lo que se acaba de mover, qué quedó por debajo de cero. */
async function buscarNegativos(movimientos: Movimiento[]): Promise<StockNegativo[]> {
  const ids = (t: Movimiento['tabla']) => [...new Set(movimientos.filter(m => m.tabla === t).map(m => m.id))];
  const [catalogo, productos] = await Promise.all([
    loadVariantCatalog(movimientos.filter(m => m.tabla !== 'product').map(m => m.productId)),
    db
      .select({ id: Product.id, name: Product.name, stock: Product.stock })
      .from(Product)
      .where(inArray(Product.id, [...new Set(movimientos.map(m => m.productId))])),
  ]);
  const nombre = new Map(productos.map(p => [p.id, p.name]));
  const combos = ids('combination'), variantes = ids('variant'), simples = ids('product');

  return [
    ...catalogo.combinations.filter(c => combos.includes(c.id))
      .map(c => ({ producto: nombre.get(c.productId) ?? '', detalle: c.combinationName, stock: c.stock })),
    ...catalogo.variants.filter(v => variantes.includes(v.id))
      .map(v => ({ producto: nombre.get(v.productId) ?? '', detalle: `${v.variantName}: ${v.variantValue}`, stock: v.stock })),
    ...productos.filter(p => simples.includes(p.id))
      .map(p => ({ producto: p.name, detalle: null, stock: p.stock })),
  ].filter(x => x.stock < 0);
}

/** Productos con inventario negativo — para un aviso en el panel */
export async function getNegativeStock() {
  return await db
    .select({ id: Product.id, name: Product.name, stock: Product.stock, slug: Product.slug })
    .from(Product)
    .where(sql`${Product.stock} < 0 AND ${Product.isDeleted} = 0`);
}
// ============================================================
// Devolver (o volver a tomar) el inventario de un pedido
// ============================================================

/** Estados en los que el pedido YA descontó inventario. */
const ESTADOS_CON_STOCK_TOMADO = ['paid', 'completed', 'processing', 'shipped'];

export const tomoStock = (estado: string | null | undefined): boolean =>
  ESTADOS_CON_STOCK_TOMADO.includes(String(estado));

export interface RenglonSinResolver {
  producto: string;
  detalle: string | null;
  cantidad: number;
  motivo: string;
}

export interface ResultadoStockPedido {
  /** Cuántos renglones se pudieron aplicar. */
  aplicados: number;
  /** Los que no, con el motivo, para poder decírselo al admin. */
  sinResolver: RenglonSinResolver[];
  /** Existencias que quedaron por debajo de cero. */
  negativos: StockNegativo[];
}

/**
 * Suma o resta el inventario de un pedido completo.
 *
 * `signo` es +1 al cancelar (devolver las piezas al almacén) y -1 al
 * revivir un pedido cancelado (volver a sacarlas).
 *
 * Por qué no basta con llamar a incrementStock:
 *
 *   El inventario de un producto con variantes NO vive en Product.stock,
 *   vive en sus hijos; Product.stock es la suma. Sumarle al padre sin tocar
 *   al hijo deja los dos números peleados, y la siguiente venta en mostrador
 *   recalcula el padre desde los hijos y borra la devolución en silencio.
 *   Así que hay que devolverle la pieza al mismo cajón del que salió y
 *   volver a cuadrar el padre.
 *
 * Qué pasa cuando no se puede saber el cajón:
 *
 *   order_items guarda variantCombinationId para las combinaciones, pero de
 *   las variantes sueltas solo guarda su descripción en texto ("Color:
 *   Dorado"). Si esa variante se renombró o se borró, no hay forma honesta
 *   de adivinar a cuál volvía. Esos renglones NO se tocan y se devuelven en
 *   `sinResolver` para que el panel los enseñe: mejor que el admin ajuste
 *   tres piezas a mano sabiendo cuáles, a que el sistema invente un número.
 */
export async function aplicarStockDePedido(
  orderId: string,
  signo: 1 | -1
): Promise<ResultadoStockPedido> {
  const { order_items } = await import('astro:db');

  const items = await db
    .select({
      productId: order_items.productId,
      productName: order_items.productName,
      quantity: order_items.quantity,
      variantCombinationId: order_items.variantCombinationId,
      variantDescription: order_items.variantDescription,
    })
    .from(order_items)
    .where(eq(order_items.orderId, orderId));

  if (items.length === 0) return { aplicados: 0, sinResolver: [], negativos: [] };

  const productIds = Array.from(new Set(items.map(i => i.productId).filter(Boolean)));

  const [combinaciones, variantes] = await Promise.all([
    db
      .select({ id: ProductVariantCombination.id, productId: ProductVariantCombination.productId })
      .from(ProductVariantCombination)
      .where(inArray(ProductVariantCombination.productId, productIds)),
    db
      .select({
        id: ProductVariant.id,
        productId: ProductVariant.productId,
        variantName: ProductVariant.variantName,
        variantValue: ProductVariant.variantValue,
      })
      .from(ProductVariant)
      .where(inArray(ProductVariant.productId, productIds)),
  ]);

  const comboPorId = new Map(combinaciones.map(c => [c.id, c]));
  const porProducto = <T extends { productId: string }>(filas: T[]) => {
    const m = new Map<string, T[]>();
    for (const f of filas) {
      if (!m.has(f.productId)) m.set(f.productId, []);
      m.get(f.productId)!.push(f);
    }
    return m;
  };
  const combosDe = porProducto(combinaciones);
  const variantesDe = porProducto(variantes);

  const norm = (s: string) => s.trim().toLowerCase();

  const movimientos: Movimiento[] = [];
  const sinResolver: RenglonSinResolver[] = [];

  for (const it of items) {
    const cantidad = Number(it.quantity) || 0;
    if (cantidad <= 0) continue;
    const delta = signo * cantidad;

    // 1. Combinación: es el único caso que el pedido identifica sin ambigüedad.
    if (it.variantCombinationId && comboPorId.has(it.variantCombinationId)) {
      const { id, productId } = comboPorId.get(it.variantCombinationId)!;
      movimientos.push({ tabla: 'combination', id, productId, delta });
      continue;
    }

    const desc = (it.variantDescription || '').trim();
    const hijosVariante = variantesDe.get(it.productId) ?? [];
    const hijosCombo = combosDe.get(it.productId) ?? [];

    // 2. Variante suelta: se busca por su descripción, que es lo único que
    //    quedó guardado. Tiene que coincidir UNA sola.
    if (desc) {
      const candidatas = hijosVariante.filter(
        v =>
          norm(`${v.variantName}: ${v.variantValue}`) === norm(desc) ||
          norm(v.variantValue) === norm(desc),
      );

      if (candidatas.length === 1) {
        movimientos.push({ tabla: 'variant', id: candidatas[0].id, productId: it.productId, delta });
        continue;
      }

      sinResolver.push({
        producto: it.productName,
        detalle: desc,
        cantidad,
        motivo: candidatas.length > 1
          ? 'hay varias variantes con ese mismo nombre'
          : 'esa variante ya no existe o se renombró',
      });
      continue;
    }

    // 3. Producto con hijos pero sin detalle guardado: no se puede adivinar.
    if (hijosCombo.length > 0 || hijosVariante.length > 0) {
      sinResolver.push({
        producto: it.productName,
        detalle: null,
        cantidad,
        motivo: 'el pedido no guardó qué variante se vendió',
      });
      continue;
    }

    // 4. Producto simple: su inventario sí vive en Product.stock.
    movimientos.push({ tabla: 'product', id: it.productId, productId: it.productId, delta });
  }

  const negativos = await moverStock(movimientos);

  return { aplicados: movimientos.length, sinResolver, negativos };
}

/**
 * Descuenta el inventario de un pedido que YA se pagó. Nunca lanza.
 *
 * El dinero ya entró, así que la falta de piezas no detiene nada: se descuenta,
 * la existencia queda en negativo y se devuelve, en palabras, lo que la tienda
 * tiene que revisar. Eso va en el correo de venta nueva.
 */
export async function descontarPedidoPagado(orderId: string): Promise<string[]> {
  try {
    const { negativos, sinResolver } = await aplicarStockDePedido(orderId, -1);
    return [
      ...negativos.map(n =>
        `${n.producto}${n.detalle ? ` (${n.detalle})` : ''}: se vendió sin existencias. Faltan ${Math.abs(n.stock)}.`
      ),
      ...sinResolver.map(r =>
        `${r.producto}${r.detalle ? ` (${r.detalle})` : ''}: no se descontaron ${r.cantidad}, porque ${r.motivo}. Ajústalo a mano.`
      ),
    ];
  } catch (e) {
    console.error('⚠️ Pedido pagado, pero no se pudo descontar su inventario:', orderId, e);
    return ['No se pudo descontar el inventario de este pedido. Ajústalo a mano.'];
  }
}
