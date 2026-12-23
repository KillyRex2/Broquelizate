// src/utils/cart-codec.ts
//
// Cómo se guarda el carrito en su cookie, y cuándo dos renglones son el mismo.
//
// ── El problema del tamaño ──
//
// El navegador admite unos 4 KB por cookie y, si te pasas, NO avisa: la descarta
// y se queda la anterior. El carrito guardaba JSON con todo —etiquetas, precios,
// el grabado repetido— y dentro de una cookie las comillas y las comas ocupan
// tres bytes cada una. Una pulsera con texto por pieza pesaba 1.4 KB, así que la
// tercera simplemente no se agregaba, sin ningún mensaje.
//
// Ahora solo va lo que el servidor no puede averiguar: producto, cantidad,
// variante y lo que escribió la clienta. Precio, nombre y etiquetas se leen de
// la base, que de todos modos es la única que cuenta.
//
//   [producto, cantidad, variante?, [[campo, valor], ...]?]
//
// Y si aun así no cabe, se dice (ver CartCookiesClient.addItem).
//
// Este archivo se carga en el servidor y en el navegador: sin imports de Astro.

import type { CartItem } from '@/interfaces';

/** Primer carácter del formato nuevo. El anterior es JSON y empieza con '['. */
const VERSION = '2';

/**
 * El tope real ronda los 4096 bytes. Safari además cuenta el nombre y los
 * atributos (vencimiento, ruta...), que aquí suman unos 80.
 */
export const CART_MAX_BYTES = 3950;

export const CART_MAX_LINES = 50;
export const CART_MAX_QUANTITY = 99;

/** Id que guardaba la ficha para productos de un solo grupo (ver variant-selection). */
const LEGACY_ID = 'calculated';

/**
 * Cambia comillas, comas y espacios (3 bytes en una cookie) por signos que
 * ocupan 1, y al revés. Es un intercambio, no un reemplazo: si la clienta
 * escribe uno de esos signos, vuelve igual.
 */
const PARES: Record<string, string> = { '"': "'", "'": '"', ',': '~', '~': ',', ' ': '_', '_': ' ' };
const intercambiar = (s: string): string => s.replace(/["',~ _]/g, c => PARES[c]!);

type Fila = [string, number, string?, Array<[string, string]>?];

const referencia = (item: CartItem): string => {
  if (item.combinationId === LEGACY_ID) return item.variantName ? `n${item.variantName}` : '';
  if (item.combinationId) return `c${item.combinationId}`;
  if (item.variantId) return `v${item.variantId}`;
  return '';
};

const valores = (item: CartItem): Array<[string, string]> =>
  (item.customizationValues ?? [])
    .filter(v => v?.fieldId && String(v.value ?? '').trim() !== '')
    .map(v => [v.fieldId, String(v.value)]);

const aFila = (item: CartItem): Fila => {
  const fila: Fila = [item.productId, item.quantity];
  const ref = referencia(item);
  const custom = valores(item);
  if (ref || custom.length) fila.push(ref);
  if (custom.length) fila.push(custom);
  return fila;
};

const deFila = (fila: unknown): CartItem | null => {
  if (!Array.isArray(fila)) return null;
  const [productId, quantity, ref, custom] = fila as Fila;
  const item: CartItem = { productId, quantity };
  if (typeof ref === 'string' && ref) {
    const id = ref.slice(1);
    if (ref[0] === 'c') item.combinationId = id;
    if (ref[0] === 'v') item.variantId = id;
    if (ref[0] === 'n') { item.combinationId = LEGACY_ID; item.variantName = id; }
  }
  if (Array.isArray(custom) && custom.length) {
    item.customizationValues = custom
      .filter(v => Array.isArray(v))
      .map(([fieldId, value]) => ({ fieldId: String(fieldId), value: String(value) }));
  }
  return item;
};

const esValido = (item: any): item is CartItem =>
  !!item &&
  typeof item.productId === 'string' && item.productId.length > 0 && item.productId.length <= 50 &&
  Number.isInteger(item.quantity) && item.quantity > 0;

export function encodeCart(items: CartItem[]): string {
  return VERSION + intercambiar(JSON.stringify(items.map(aFila)));
}

/**
 * Lee el carrito, en el formato nuevo o en el anterior. Nunca lanza: una cookie
 * dañada es un carrito vacío, no una página rota.
 */
export function decodeCart(raw: string | null | undefined): CartItem[] {
  if (!raw) return [];
  try {
    const items = raw[0] === VERSION
      ? (JSON.parse(intercambiar(raw.slice(1))) as unknown[]).map(deFila)
      : JSON.parse(raw);
    if (!Array.isArray(items)) return [];
    return items
      .filter(esValido)
      .map(i => ({ ...i, quantity: Math.min(i.quantity, CART_MAX_QUANTITY) }))
      .slice(0, CART_MAX_LINES);
  } catch {
    return [];
  }
}

/** Bytes que ocupa ya en la cookie, con la misma codificación que js-cookie. */
export function cartCookieSize(encoded: string): number {
  return encodeURIComponent(encoded)
    .replace(/%(2[346BF]|3[AC-F]|40|5[BDE]|60|7[BCD])/g, '_').length;
}

/**
 * Identifica un renglón: producto, variante y personalización.
 *
 * Antes no miraba la personalización, así que una pulsera que dice "Luis"
 * reemplazaba a la que decía "Ana". No depende de la posición, que cambia si se
 * edita el carrito en otra pestaña, ni del orden en que se llenaron los campos.
 */
export function cartLineId(item: CartItem): string {
  const personalizacion = valores(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const texto = JSON.stringify([referencia(item), personalizacion]);
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < texto.length; i++) h = Math.imul(h ^ texto.charCodeAt(i), 0x01000193);
  return `${item.productId}.${(h >>> 0).toString(36)}`;
}
