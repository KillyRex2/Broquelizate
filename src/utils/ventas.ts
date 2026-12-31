// src/utils/ventas.ts
//
// Las cuentas del panel: cuánto se vendió, contra qué se compara, con qué se pagó
// y qué salió más. El dashboard y /admin/stats salen de aquí.
//
// Cada tarjeta y cada gráfica hacía su propia cuenta y no coincidían: con las
// mismas ventas, "este mes" valía distinto según el botón que estuviera puesto.
//
// Los días son claves 'YYYY-MM-DD' en la zona del negocio (ver datetime.ts), que
// se comparan como texto. Sin imports de Astro: se prueba sin base de datos.

import { partesDelPedido } from '@/utils/pago-dividido';
import { normalizeAdHoc } from '@/utils/pos-adhoc';
import { normalizeExtras } from '@/utils/pos-extra';
import { nombreDelMetodo } from '@/utils/ticket';

// ── Días y meses ──────────────────────────────────────────────

const dos = (n: number) => String(n).padStart(2, '0');
const partes = (dia: string) => dia.split('-').map(Number);

export function sumarDias(dia: string, n: number): string {
  const [y, m, d] = partes(dia);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** El mismo día de otro mes. Si no existe, el último: 31 de diciembre → 30 de noviembre. */
export function sumarMeses(dia: string, n: number): string {
  const [y, m, d] = partes(dia);
  const total = y * 12 + (m - 1) + n;
  const anio = Math.floor(total / 12), mes = (total % 12) + 1;
  const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  return `${anio}-${dos(mes)}-${dos(Math.min(d, ultimo))}`;
}

const inicioDeMes = (dia: string) => `${dia.slice(0, 7)}-01`;

const diasEntre = (desde: string, hasta: string) =>
  Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000) + 1;

/** '2026-12-05' → '5 dic', o lo que se pida en `opciones`. */
export const textoDeDia = (dia: string, opciones: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) =>
  new Date(`${dia}T12:00:00Z`).toLocaleDateString('es-MX', { timeZone: 'UTC', ...opciones });

// ── Periodos ──────────────────────────────────────────────────

export type Periodo = '7d' | '30d' | '12m';

export const PERIODOS: { clave: Periodo; boton: string; titulo: string; anterior: string }[] = [
  { clave: '7d',  boton: '7 días',   titulo: 'Últimos 7 días',   anterior: 'los 7 días anteriores' },
  { clave: '30d', boton: '30 días',  titulo: 'Últimos 30 días',  anterior: 'los 30 días anteriores' },
  { clave: '12m', boton: '12 meses', titulo: 'Últimos 12 meses', anterior: 'los 12 meses anteriores' },
];

export interface Rango { desde: string; hasta: string }

/** El periodo y el tramo contra el que se compara, que siempre mide lo mismo. */
export function rangosDe(periodo: Periodo, hoy: string): { actual: Rango; anterior: Rango } {
  if (periodo === '12m') {
    const desde = inicioDeMes(sumarMeses(hoy, -11));
    return {
      actual: { desde, hasta: hoy },
      anterior: { desde: sumarMeses(desde, -12), hasta: sumarMeses(hoy, -12) },
    };
  }
  const dias = periodo === '7d' ? 7 : 30;
  const desde = sumarDias(hoy, 1 - dias);
  return {
    actual: { desde, hasta: hoy },
    anterior: { desde: sumarDias(desde, -dias), hasta: sumarDias(desde, -1) },
  };
}

/**
 * El mes en curso contra los mismos días del anterior. Comparar un mes a medias
 * con uno completo hacía que el día 5 siempre pareciera un desastre.
 */
export function mesALaFecha(hoy: string): { actual: Rango; anterior: Rango } {
  return {
    actual: { desde: inicioDeMes(hoy), hasta: hoy },
    anterior: { desde: inicioDeMes(sumarMeses(hoy, -1)), hasta: sumarMeses(hoy, -1) },
  };
}

/** Desde cuándo hay que traer ventas para armar todos los periodos y sus comparaciones. */
export const primerDiaNecesario = (hoy: string): string => rangosDe('12m', hoy).anterior.desde;

/** null si antes no hubo nada: un "+100%" contra cero no quiere decir nada. */
export const cambio = (actual: number, antes: number): number | null =>
  antes > 0 ? ((actual - antes) / antes) * 100 : null;

// ── Ventas ────────────────────────────────────────────────────

export interface Venta {
  id: string;
  dia: string;
  total: number;
  paymentMethod: string;
  shippingAddress: string | null;
}

export interface Renglon {
  orderId: string;
  productId: string;
  productName: string;
  quantity: number;
  subtotal: number;
}

const leerJson = (texto: string | null | undefined): Record<string, any> => {
  try { return JSON.parse(texto || '{}') || {}; } catch { return {}; }
};

const dentro = (r: Rango) => (v: { dia: string }) => v.dia >= r.desde && v.dia <= r.hasta;
const sumar = (ventas: Venta[]) => ventas.reduce((s, v) => s + v.total, 0);

export interface Totales { total: number; ventas: number; promedio: number }

export function totalesDe(ventas: Venta[], rango: Rango): Totales {
  const suyas = ventas.filter(dentro(rango));
  const total = sumar(suyas);
  return { total, ventas: suyas.length, promedio: suyas.length ? total / suyas.length : 0 };
}

/** Piezas por venta. Los productos momentáneos no viven en order_items: hay que sumarlos aparte. */
export function piezasPorVenta(ventas: Venta[], renglones: Renglon[], rango: Rango): number {
  const suyas = ventas.filter(dentro(rango));
  if (!suyas.length) return 0;
  const ids = new Set(suyas.map(v => v.id));
  const deCatalogo = renglones.reduce((s, r) => s + (ids.has(r.orderId) ? r.quantity : 0), 0);
  const momentaneas = suyas.reduce((s, v) =>
    s + normalizeAdHoc(leerJson(v.shippingAddress).adHocItems ?? []).reduce((n, i) => n + i.quantity, 0), 0);
  return (deCatalogo + momentaneas) / suyas.length;
}

/** Con qué se pagó, de mayor a menor. Un pago dividido suma a cada método su parte. */
export function porMetodo(ventas: Pick<Venta, 'paymentMethod' | 'total' | 'shippingAddress'>[]) {
  const mapa = new Map<string, { metodo: string; total: number; ventas: number }>();
  for (const v of ventas) {
    for (const { metodo, monto } of partesDelPedido(v)) {
      const nombre = nombreDelMetodo(metodo);
      const fila = mapa.get(nombre) ?? { metodo: nombre, total: 0, ventas: 0 };
      fila.total += monto;
      fila.ventas += 1;
      mapa.set(nombre, fila);
    }
  }
  return [...mapa.values()].sort((a, b) => b.total - a.total);
}

export interface Barra { desde: string; hasta: string; total: number; ventas: number }

/** Una barra por día o por mes, con los vacíos en cero: un hueco también es información. */
function barrasDe(periodo: Periodo, ventas: Venta[], { desde, hasta }: Rango): Barra[] {
  const largo = periodo === '12m' ? 7 : 10; // 'YYYY-MM' o 'YYYY-MM-DD'
  const barras = new Map<string, Barra>();
  for (let d = desde; d <= hasta; d = periodo === '12m' ? sumarMeses(d, 1) : sumarDias(d, 1)) {
    const fin = periodo === '12m' ? sumarDias(sumarMeses(d, 1), -1) : d;
    barras.set(d.slice(0, largo), { desde: d, hasta: fin < hasta ? fin : hasta, total: 0, ventas: 0 });
  }
  for (const v of ventas) {
    const barra = barras.get(v.dia.slice(0, largo));
    if (barra) { barra.total += v.total; barra.ventas += 1; }
  }
  return [...barras.values()];
}

export interface Resumen extends Totales {
  periodo: Periodo;
  anterior: number;
  cambio: number | null;
  barras: Barra[];
  mejor: Barra | null;
  /** Lo que se vende en un día (o un mes) normal, contando desde la primera venta. */
  porBarra: number;
  metodos: { metodo: string; total: number; ventas: number; parte: number }[];
  productos: { productId: string; nombre: string; piezas: number; total: number }[];
}

export function resumir(
  periodo: Periodo, hoy: string, ventas: Venta[], renglones: Renglon[], primeraVenta: string | null,
): Resumen {
  const { actual, anterior } = rangosDe(periodo, hoy);
  const suyas = ventas.filter(dentro(actual));
  const totales = totalesDe(ventas, actual);
  const antes = totalesDe(ventas, anterior).total;

  const barras = barrasDe(periodo, suyas, actual);
  const mejor = barras.reduce<Barra | null>((m, b) => (b.total > (m?.total ?? 0) ? b : m), null);
  // Una tienda que abrió hace tres meses no vendió "poco" los otros nueve.
  const abiertas = barras.filter(b => !primeraVenta || b.hasta >= primeraVenta).length;

  const ids = new Set(suyas.map(v => v.id));
  const productos = new Map<string, Resumen['productos'][number]>();
  for (const r of renglones) {
    if (!ids.has(r.orderId)) continue;
    const fila = productos.get(r.productId) ?? { productId: r.productId, nombre: r.productName, piezas: 0, total: 0 };
    fila.piezas += r.quantity;
    fila.total += r.subtotal;
    productos.set(r.productId, fila);
  }

  return {
    ...totales,
    periodo,
    anterior: antes,
    cambio: cambio(totales.total, antes),
    barras,
    mejor,
    porBarra: abiertas ? totales.total / abiertas : 0,
    metodos: porMetodo(suyas).map(m => ({ ...m, parte: totales.total > 0 ? (m.total / totales.total) * 100 : 0 })),
    productos: [...productos.values()].sort((a, b) => b.piezas - a.piezas || b.total - a.total).slice(0, 5),
  };
}

/** El tope del eje: un número redondo, con cuatro divisiones también redondas. */
export function topeDelEje(maximo: number): number {
  if (maximo <= 0) return 100;
  const paso = maximo / 4;
  const base = 10 ** Math.floor(Math.log10(paso));
  return 4 * base * [1, 2, 2.5, 5, 10].find(n => n * base >= paso - 1e-9)!;
}

// ── Ganancia ──────────────────────────────────────────────────

interface PedidoConCargos {
  subtotal: number | null;
  tax?: number | null;
  shippingCost?: number | null;
  total: number | null;
  shippingAddress: string | null;
}

/** Lo que se descontó: lo que debía sumar el pedido menos lo que se cobró. */
export function descuentoDe(p: PedidoConCargos): number {
  const extras = normalizeExtras(leerJson(p.shippingAddress).extraCharges ?? []).reduce((s, e) => s + e.amount, 0);
  const debia = (p.subtotal ?? 0) + (p.tax ?? 0) + (p.shippingCost ?? 0) + extras;
  return Math.max(0, Math.round((debia - (p.total ?? 0)) * 100) / 100);
}

/**
 * Precio menos costo, ya con el descuento restado.
 *
 * Un producto sin costo capturado no entra: contarlo con costo cero lo hacía ver
 * como ganancia pura. Se devuelven sus piezas para poder avisar. El descuento se
 * reparte: solo se resta lo que toca a lo que sí tiene costo.
 */
export function gananciaDe(
  pedido: PedidoConCargos,
  renglones: { productId: string; price: number; quantity: number }[],
  costos: Map<string, number>,
): { ganancia: number; piezasSinCosto: number } {
  let bruta = 0, conCosto = 0, piezasSinCosto = 0;
  for (const r of renglones) {
    const costo = costos.get(r.productId) ?? 0;
    if (costo <= 0) { piezasSinCosto += r.quantity; continue; }
    bruta += (r.price - costo) * r.quantity;
    conCosto += r.price * r.quantity;
  }
  const subtotal = pedido.subtotal ?? 0;
  const parte = subtotal > 0 ? Math.min(1, conCosto / subtotal) : 0;
  return { ganancia: bruta - descuentoDe(pedido) * parte, piezasSinCosto };
}
