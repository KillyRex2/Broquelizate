// Datos mínimos para las pruebas. Cada función inserta una fila válida y deja
// cambiar solo lo que la prueba necesita decir.
import { db, eq, order_items, orders, Product, ProductVariant, ProductVariantCombination } from 'astro:db';

export async function producto(id: string, datos: Record<string, unknown> = {}) {
  await db.insert(Product).values({
    id, name: id, price: 300, description: '', category: 'Titanio', slug: id, type: 'Anillos',
    stock: 10, hasVariants: false, isDeleted: false, user: 'admin', customizationFields: '[]', ...datos,
  } as any);
}

/** Producto con un solo grupo: su existencia vive en ProductVariant. */
export async function productoConColores(
  id: string,
  colores: Record<string, { ajuste?: number; stock?: number; isActive?: boolean }>,
  datos: Record<string, unknown> = {}
) {
  const total = Object.values(colores).reduce((s, c) => s + (c.stock ?? 0), 0);
  await producto(id, { hasVariants: true, stock: total, ...datos });
  await db.insert(ProductVariant).values(Object.entries(colores).map(([color, c]) => ({
    id: `${id}-${color}`, productId: id, variantName: 'Color', variantValue: color,
    priceAdjustment: c.ajuste ?? 0, stock: c.stock ?? 0, isActive: c.isActive ?? true, createdAt: new Date(),
  })) as any);
}

/** Producto con dos grupos: su existencia vive en ProductVariantCombination. */
export async function productoConCombinaciones(
  id: string,
  combinaciones: Record<string, { price: number; stock: number; isActive?: boolean }>,
  datos: Record<string, unknown> = {}
) {
  const total = Object.values(combinaciones).reduce((s, c) => s + c.stock, 0);
  await producto(id, { hasVariants: true, stock: total, ...datos });
  const variante = (variantName: string, variantValue: string) => ({
    id: `${id}-${variantValue}`, productId: id, variantName, variantValue,
    priceAdjustment: 0, stock: 5, isActive: true, createdAt: new Date(),
  });
  await db.insert(ProductVariant).values([
    variante('Color', 'Dorado'), variante('Color', 'Plateado'), variante('Talla', 'Chica'), variante('Talla', 'Grande'),
  ] as any);
  const filas = Object.entries(combinaciones).map(([combinationName, c]) => ({
    id: `${id}-${combinationName}`, productId: id, combinationName,
    price: c.price, stock: c.stock, isActive: c.isActive ?? true, createdAt: new Date(),
  }));
  if (filas.length) await db.insert(ProductVariantCombination).values(filas as any);
}

interface Renglon {
  productId: string;
  quantity?: number;
  variantCombinationId?: string | null;
  variantDescription?: string | null;
}

export async function pedido(ref: string, renglones: Renglon[], datos: Record<string, unknown> = {}) {
  await db.insert(orders).values({
    id: ref, orderNumber: `MP-${ref}`, customerEmail: 'clienta@ejemplo.com', shippingAddress: '{}',
    subtotal: 300, tax: 0, total: 300, paymentMethod: 'mercadopago', status: 'pending',
    createdAt: new Date(), externalReference: ref, deliveryMethod: 'pickup', shippingCost: 0, ...datos,
  } as any);
  await db.insert(order_items).values(renglones.map((r, i) => ({
    id: `${ref}-${i}`, orderId: ref, productId: r.productId, productName: r.productId,
    quantity: r.quantity ?? 1, price: 300, subtotal: 300,
    variantCombinationId: r.variantCombinationId ?? null, variantDescription: r.variantDescription ?? null,
  })) as any);
}

export const leerPedido = async (id: string) =>
  (await db.select().from(orders).where(eq(orders.id, id)))[0]!;

/** Existencia de un producto, una variante o una combinación, por su id. */
export async function stock(id: string): Promise<number> {
  for (const tabla of [Product, ProductVariant, ProductVariantCombination] as any[]) {
    const [fila] = await db.select({ stock: tabla.stock }).from(tabla).where(eq(tabla.id, id));
    if (fila) return fila.stock as number;
  }
  throw new Error(`No existe: ${id}`);
}
