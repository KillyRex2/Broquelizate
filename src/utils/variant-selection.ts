// src/utils/variant-selection.ts
//
// Qué variante eligió la clienta, cuánto cuesta y cuántas quedan.
//
// El inventario de un producto con variantes vive en una de dos tablas:
//
//   · un solo grupo (Color)       → ProductVariant: precio base + ajuste
//   · dos grupos o más (Color y Talla) → ProductVariantCombination: precio propio
//
// Cada paso de la compra resolvía esto por su cuenta y no coincidían. Con un
// solo grupo, la ficha mostraba $350, el servidor calculaba $300 y el pago con
// tarjeta se rechazaba; Mercado Pago sí pasaba, pero cobrando $300, y la
// existencia de esa variante no bajaba nunca. Ahora la ficha guarda el id de la
// variante y el carrito, el cobro y el inventario preguntan aquí.

import { db, inArray, ProductVariant, ProductVariantCombination } from 'astro:db';

export interface VariantCatalog {
  combinations: Array<{
    id: string; productId: string; combinationName: string | null;
    price: number; stock: number; sku: string | null; isActive: boolean;
  }>;
  variants: Array<{
    id: string; productId: string; variantName: string; variantValue: string;
    priceAdjustment: number; stock: number; sku: string | null; isActive: boolean;
  }>;
}

export interface VariantSelection {
  productId: string;
  combinationId?: string | null;
  variantId?: string | null;
  /** El texto que se le muestra a la clienta ("Dorado"). */
  variantCombination?: unknown;
}

export interface ResolvedVariant {
  kind: 'combination' | 'variant';
  id: string;
  label: string;
  unitPrice: number;
  stock: number;
  sku: string | null;
}

/**
 * Id que guardaba la ficha cuando no encontraba combinación, o sea siempre que
 * el producto tenía un solo grupo. Ya no se escribe, pero la cookie del carrito
 * dura un mes: esas clientas siguen teniendo derecho a pagar.
 */
const LEGACY_ID = 'calculated';

/** Las variantes y combinaciones de esos productos, en un solo viaje a la base. */
export async function loadVariantCatalog(productIds: string[]): Promise<VariantCatalog> {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (ids.length === 0) return { combinations: [], variants: [] };

  const [combinations, variants] = await Promise.all([
    db.select().from(ProductVariantCombination).where(inArray(ProductVariantCombination.productId, ids)),
    db.select().from(ProductVariant).where(inArray(ProductVariant.productId, ids)),
  ]);
  return { combinations, variants } as VariantCatalog;
}

const labelOf = (v: { variantName: string; variantValue: string }): string =>
  `${v.variantName}: ${v.variantValue}`;

const groupCount = (variants: VariantCatalog['variants']): number =>
  new Set(variants.map(v => v.variantName)).size;

/**
 * La variante elegida, o null si el producto no tiene o ya no existe.
 *
 * Solo busca entre las variantes DE ESE producto. Antes bastaba con que el id
 * existiera: mandando un anillo de $5,000 con la combinación de un broquel de
 * $50, el servidor cobraba $50 por el anillo.
 */
export function resolveVariant(
  selection: VariantSelection,
  basePrice: number,
  catalog: VariantCatalog
): ResolvedVariant | null {
  const refId = selection.combinationId || selection.variantId;
  if (!refId) return null;

  const combination = catalog.combinations.find(
    c => c.id === refId && c.productId === selection.productId && c.isActive !== false
  );
  if (combination) {
    return {
      kind: 'combination',
      id: combination.id,
      label: combination.combinationName ?? '',
      unitPrice: Number(combination.price) || 0,
      stock: Number(combination.stock) || 0,
      sku: combination.sku ?? null,
    };
  }

  const own = catalog.variants.filter(v => v.productId === selection.productId && v.isActive !== false);
  let variant = own.find(v => v.id === refId);

  if (!variant && refId === LEGACY_ID && groupCount(own) === 1) {
    const text = String(selection.variantCombination ?? '').trim();
    const matches = own.filter(v => text === v.variantValue || text === labelOf(v));
    if (matches.length === 1) variant = matches[0];
  }
  if (!variant) return null;

  return {
    kind: 'variant',
    id: variant.id,
    label: labelOf(variant),
    unitPrice: (Number(basePrice) || 0) + (Number(variant.priceAdjustment) || 0),
    stock: Number(variant.stock) || 0,
    sku: variant.sku ?? null,
  };
}

/**
 * ¿Hay que elegir variante para poder vender este producto?
 *
 * No, si tiene dos grupos y nunca se generaron sus combinaciones: ahí no hay
 * nada que elegir en la base, y bloquearlo sacaría de la tienda productos que
 * hoy se venden con el precio y la existencia del producto.
 */
export function requiresVariant(productId: string, catalog: VariantCatalog): boolean {
  if (catalog.combinations.some(c => c.productId === productId && c.isActive !== false)) return true;
  return groupCount(catalog.variants.filter(v => v.productId === productId && v.isActive !== false)) === 1;
}
