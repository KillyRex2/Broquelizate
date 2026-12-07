// src/utils/meta-pixel.ts
//
// Eventos de conversión del píxel de Meta.
//
// El código base del píxel vive en components/MetaPixel.astro y solo manda
// 'PageView'. Esto es la otra mitad: los eventos que le dicen a Meta QUÉ pasó
// y CUÁNTO valió, que es lo único con lo que un anuncio puede optimizar.
//
// ── Por qué este archivo existe en vez de llamar a fbq() en cada página ──
//
// Las cargas de los eventos son datos puros y se pueden probar sin navegador.
// El envío, en cambio, depende de que fbq exista, y fbq falta más seguido de
// lo que parece: en local, en las previsualizaciones de Netlify y en cualquier
// visitante con bloqueador de anuncios. Si cada página llamara a fbq directo,
// cada una tendría que acordarse de esa guarda; con una sola puerta de salida,
// el que se olvide no rompe la página de un cliente que iba a comprar.
//
// ── La moneda no es decorativa ──
//
// Meta interpreta 'value' en la moneda que se le mande. Un Purchase de 850 sin
// 'currency' se asume en la moneda de la cuenta de anuncios; si esa cuenta
// quedó en USD, un pedido de $850 MXN entra como 850 dólares y el informe de
// retorno sale ~17 veces inflado. Por eso MONEDA va en cada carga, no como
// opción.

export const MONEDA = 'MXN';

/** Centavos arriba o abajo importan poco; un valor con 14 decimales sí rompe. */
function dinero(n: unknown): number {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return 0;
  return Math.round(v * 100) / 100;
}

function texto(v: unknown): string {
  return v == null ? '' : String(v);
}

function entero(n: unknown, porDefecto = 1): number {
  const v = Math.trunc(Number(n));
  return Number.isFinite(v) && v > 0 ? v : porDefecto;
}

export interface ArticuloMeta {
  id: unknown;
  nombre?: unknown;
  precio?: unknown;
  cantidad?: unknown;
}

export interface CargaMeta {
  content_type: 'product';
  content_ids: string[];
  value: number;
  currency: string;
  contents: Array<{ id: string; quantity: number; item_price: number }>;
  num_items?: number;
  content_name?: string;
}

/**
 * 'contents' es la forma que Meta usa para el catálogo y los anuncios
 * dinámicos; 'content_ids' es la vieja, que varias herramientas todavía leen.
 * Se mandan las dos porque cuestan nada y cuál lee cada informe no lo decide
 * la tienda.
 */
function piezas(articulos: ArticuloMeta[]) {
  return articulos
    .filter((a) => a && texto(a.id) !== '')
    .map((a) => ({
      id: texto(a.id),
      quantity: entero(a.cantidad),
      item_price: dinero(a.precio),
    }));
}

function sumaDe(contents: Array<{ quantity: number; item_price: number }>): number {
  return dinero(contents.reduce((t, c) => t + c.item_price * c.quantity, 0));
}

/** Alguien abrió la ficha de un producto. */
export function cargaViewContent(a: ArticuloMeta): CargaMeta {
  const contents = piezas([{ ...a, cantidad: 1 }]);
  return {
    content_type: 'product',
    content_ids: contents.map((c) => c.id),
    content_name: texto(a.nombre),
    value: dinero(a.precio),
    currency: MONEDA,
    contents,
  };
}

/** Alguien metió algo al carrito. El valor es lo que metió, no el carrito entero. */
export function cargaAddToCart(a: ArticuloMeta): CargaMeta {
  const contents = piezas([a]);
  return {
    content_type: 'product',
    content_ids: contents.map((c) => c.id),
    content_name: texto(a.nombre),
    value: sumaDe(contents),
    currency: MONEDA,
    contents,
    num_items: contents.reduce((t, c) => t + c.quantity, 0),
  };
}

/** Alguien llegó al checkout. */
export function cargaInitiateCheckout(
  articulos: ArticuloMeta[],
  total?: unknown
): CargaMeta {
  const contents = piezas(articulos);
  // Si llega un total del servidor se usa ese: incluye envío y lo que el
  // cliente va a pagar de verdad. La suma de piezas es el respaldo.
  const valor = total == null ? sumaDe(contents) : dinero(total);
  return {
    content_type: 'product',
    content_ids: contents.map((c) => c.id),
    value: valor,
    currency: MONEDA,
    contents,
    num_items: contents.reduce((t, c) => t + c.quantity, 0),
  };
}

/**
 * Se compró.
 *
 * 'value' es el total que pagó el cliente, envío incluido, porque es el dinero
 * que entró a la tienda y es con lo que se compara el gasto en anuncios. Si
 * algún día se quiere el retorno solo sobre producto, hay que cambiarlo aquí y
 * decirlo en los informes: no se puede cambiar el significado a medias.
 */
export function cargaPurchase(articulos: ArticuloMeta[], total: unknown): CargaMeta {
  const contents = piezas(articulos);
  return {
    content_type: 'product',
    content_ids: contents.map((c) => c.id),
    value: dinero(total),
    currency: MONEDA,
    contents,
    num_items: contents.reduce((t, c) => t + c.quantity, 0),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Envío
// ─────────────────────────────────────────────────────────────────────────────

type Fbq = (
  metodo: string,
  nombre: string,
  carga?: object,
  opciones?: { eventID?: string }
) => void;

function fbqDisponible(): Fbq | null {
  if (typeof window === 'undefined') return null;
  const fbq = (window as unknown as { fbq?: unknown }).fbq;
  return typeof fbq === 'function' ? (fbq as Fbq) : null;
}

/**
 * Nunca lanza. Un evento de medición que tumba el botón de pagar cuesta más
 * que el dato que iba a guardar.
 */
export function enviarEventoMeta(
  nombre: string,
  carga: CargaMeta | Record<string, unknown>,
  opciones?: { eventID?: string }
): boolean {
  try {
    const fbq = fbqDisponible();
    if (!fbq) return false;
    if (opciones?.eventID) fbq('track', nombre, carga, { eventID: opciones.eventID });
    else fbq('track', nombre, carga);
    return true;
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Que una compra no se cuente dos veces
// ─────────────────────────────────────────────────────────────────────────────
//
// order-success es una URL normal: se recarga con F5, se vuelve con el botón
// atrás, se comparte por WhatsApp y el navegador la restaura al reabrirse.
// Cada una de esas veces mandaría otro Purchase, y un Purchase repetido no se
// ve raro en el informe: se ve como más ventas. La tienda acabaría decidiendo
// cuánto gastar en anuncios con ingresos que no existieron.
//
// Dos capas, porque cada una tapa lo que la otra no:
//
//   eventID  Meta descarta un evento con el mismo id y nombre dentro de 48h,
//            incluso desde otro dispositivo o navegador. No cubre una recarga
//            una semana después.
//   memoria  localStorage recuerda para siempre en ESE navegador, y además
//            evita la petición. No cubre otro dispositivo.

const PREFIJO_COMPRA = 'meta-compra:';

/** Modo privado y algunos navegadores bloqueados tiran al leer localStorage. */
function almacen(): Storage | null {
  try {
    const s = window.localStorage;
    const prueba = '__meta_prueba__';
    s.setItem(prueba, '1');
    s.removeItem(prueba);
    return s;
  } catch {
    return null;
  }
}

export function compraYaContada(orderId: string): boolean {
  if (!orderId) return false;
  const s = almacen();
  // Sin almacén se manda: perder una venta real en el informe es peor que el
  // riesgo de duplicarla, y para eso está el eventID.
  if (!s) return false;
  try {
    return s.getItem(PREFIJO_COMPRA + orderId) !== null;
  } catch {
    return false;
  }
}

export function marcarCompraContada(orderId: string): void {
  if (!orderId) return;
  const s = almacen();
  if (!s) return;
  try {
    s.setItem(PREFIJO_COMPRA + orderId, String(Date.now()));
  } catch {
    /* lleno o bloqueado: el eventID sigue cubriendo las 48h */
  }
}

/**
 * Manda Purchase una sola vez por pedido. Devuelve true solo si se mandó
 * ahora, para poder distinguir "no se mandó porque ya estaba" de "no se mandó
 * porque no hay píxel".
 */
export function enviarCompraUnaVez(
  orderId: string,
  articulos: ArticuloMeta[],
  total: unknown
): boolean {
  const id = texto(orderId);
  if (!id) return false;
  if (compraYaContada(id)) return false;
  const mandado = enviarEventoMeta('Purchase', cargaPurchase(articulos, total), {
    eventID: id,
  });
  // Solo se marca si de verdad salió: si el píxel no estaba cargado todavía,
  // la siguiente visita debe poder intentarlo.
  if (mandado) marcarCompraContada(id);
  return mandado;
}
