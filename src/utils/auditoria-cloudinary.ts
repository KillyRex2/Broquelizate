// src/utils/auditoria-cloudinary.ts
//
// Recupera el espacio de Cloudinary que se acumuló ANTES de que las imágenes
// de las clientas tuvieran carpeta propia.
//
// utils/limpieza-cloudinary resuelve el problema de aquí en adelante: mira
// solo dentro de la carpeta de personalización, así que una foto de producto
// nunca entra en el conjunto de candidatas. Esto es lo otro: el montón viejo,
// donde las fotos del catálogo y las pruebas de las clientas están revueltas
// en la raíz sin nada que las distinga.
//
// ── Por qué esto es más peligroso que la limpieza normal ──
//
// Aquí el único criterio posible es "nadie la está usando". Si el escaneo se
// deja una sola fuente de referencias fuera, esa imagen parece huérfana y se
// borra. Y lo que se borra puede ser la foto de portada de un producto que se
// está vendiendo ahora mismo.
//
// Por eso no se enumeran a mano las columnas que "deberían" tener URLs. Se
// recorren TODAS las tablas y se convierte cada fila entera a texto para
// buscar en ella. Es más lento y da igual: corre de vez en cuando, a mano, y
// equivocarse cuesta mucho más que unos segundos.
//
// Las dos cosas que el escaneo NO puede ver, comprobadas a mano al escribir
// esto y que hay que volver a comprobar si cambian:
//
//   · URLs escritas a mano en el código (un banner, un placeholder). Hoy no
//     hay ninguna: `grep -rE "res\.cloudinary\.com" src/ public/ db/` sale
//     vacío. Si algún día se agrega una, va en URLS_INTOCABLES.
//   · Imágenes que alguien subió desde el panel de Cloudinary y usa fuera de
//     la tienda. Para eso está el periodo de gracia y el modo reporte.
//
// ── Cómo se usa ──
//
//   1. modo 'reporte': no borra nada. Devuelve cuántas sobran, cuánto pesan y
//      la lista completa para revisarla.
//   2. Revisar esa lista. De verdad: es el único momento en que se puede.
//   3. modo 'borrar' pasando en `esperadas` el número exacto que dio el
//      reporte. Si el número cambió entre una cosa y otra, no borra nada.

import { v2 as cloudinary } from 'cloudinary';
import {
  db, User, Role, Product, ProductImage, ProductVariant, ProductVariantCombination,
  VariantCombinationItem, orders, order_items, Client, Collection, CollectionProduct,
  CatalogOption, ShippingQuote,
} from 'astro:db';
import { idsEnTexto, type RecursoCloudinary } from './limpieza-cloudinary';
import { CART_IMAGE_GRACE_DAYS } from './cart-lifetime';

/**
 * La configuración va aquí dentro y no en el cuerpo del módulo a propósito.
 *
 * Configurar al importar significa que cargar este archivo ya exige las
 * variables de entorno, aunque solo se quiera usar una función pura. Rompe las
 * pruebas y rompe cualquier script que lo importe de paso, con un error que no
 * explica nada ("Cannot read properties of undefined"). Solo lo llama lo que
 * de verdad habla con Cloudinary.
 */
function configurar() {
  const env: any = (import.meta as any)?.env ?? {};
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
  });
}

/**
 * Identificadores que no se tocan nunca, pase lo que pase con el escaneo.
 *
 * Aquí va cualquier imagen que se use desde fuera de la base: una URL escrita
 * a mano en el código, un banner que alguien enlazó en redes, lo que sea. Se
 * aceptan identificadores completos o prefijos terminados en '/'.
 */
export const IDS_INTOCABLES: string[] = [
  // Las imágenes de muestra que Cloudinary crea al abrir la cuenta. No
  // estorban y borrarlas confunde más de lo que ayuda.
  'samples/',
  'cld-sample',
  'cld-sample-2',
  'cld-sample-3',
  'cld-sample-4',
  'cld-sample-5',
  'sample',
];

/**
 * La misma gracia que la limpieza normal. Esto recorre TODO Cloudinary, también
 * la carpeta de las clientas, así que un margen menor borraría imágenes de
 * carritos vivos por la puerta de atrás.
 */
export const DIAS_DE_GRACIA = CART_IMAGE_GRACE_DAYS;

/**
 * Todas las tablas, no una selección.
 *
 * Elegir cuáles mirar es justo la decisión que puede salir mal, así que no se
 * elige: si mañana alguien agrega una tabla con imágenes y la olvida aquí, el
 * fallo es visible (no aparece en el recuento) en vez de silencioso.
 */
const TABLAS: Array<[string, any]> = [
  ['User', User], ['Role', Role], ['Product', Product], ['ProductImage', ProductImage],
  ['ProductVariant', ProductVariant], ['ProductVariantCombination', ProductVariantCombination],
  ['VariantCombinationItem', VariantCombinationItem], ['orders', orders],
  ['order_items', order_items], ['Client', Client], ['Collection', Collection],
  ['CollectionProduct', CollectionProduct], ['CatalogOption', CatalogOption],
  ['ShippingQuote', ShippingQuote],
];

export function esIntocable(publicId: string): boolean {
  return IDS_INTOCABLES.some((p) => (p.endsWith('/') ? publicId.startsWith(p) : publicId === p));
}

export interface Candidata {
  public_id: string;
  bytes: number;
  created_at: string;
  url?: string;
}

export interface Clasificacion {
  candidatas: Candidata[];
  enUso: number;
  recientes: number;
  intocables: number;
  bytesCandidatas: number;
}

/**
 * Decide qué sobra. Sin red y sin base, para poder probarlo.
 */
export function clasificar(
  recursos: RecursoCloudinary[],
  idsEnUso: Set<string>,
  ahoraMs: number,
  diasDeGracia: number = DIAS_DE_GRACIA
): Clasificacion {
  const limite = ahoraMs - diasDeGracia * 24 * 60 * 60 * 1000;
  const candidatas: Candidata[] = [];
  let enUso = 0, recientes = 0, intocables = 0;

  for (const r of recursos) {
    if (!r?.public_id) continue;
    if (esIntocable(r.public_id)) { intocables++; continue; }
    if (idsEnUso.has(r.public_id)) { enUso++; continue; }

    const creada = Date.parse(r.created_at);
    // Sin fecha legible se conserva. No se borra lo que no se puede fechar.
    if (!Number.isFinite(creada) || creada >= limite) { recientes++; continue; }

    candidatas.push({
      public_id: r.public_id,
      bytes: Number(r.bytes) || 0,
      created_at: r.created_at,
      url: r.secure_url,
    });
  }

  // De la más pesada a la más ligera: si hay que revisar a ojo, que las que
  // más espacio liberan estén arriba.
  candidatas.sort((a, b) => b.bytes - a.bytes);

  return {
    candidatas,
    enUso,
    recientes,
    intocables,
    bytesCandidatas: candidatas.reduce((t, c) => t + c.bytes, 0),
  };
}

/** Recorre todas las tablas y junta los identificadores referenciados. */
export async function idsReferenciados(): Promise<{ ids: Set<string>; porTabla: Record<string, number> }> {
  const ids = new Set<string>();
  const porTabla: Record<string, number> = {};

  for (const [nombre, tabla] of TABLAS) {
    try {
      const filas = await db.select().from(tabla).all();
      let encontrados = 0;
      for (const fila of filas) {
        // La fila entera a texto: así da igual en qué columna esté la URL y
        // si mañana se agrega otra.
        for (const id of idsEnTexto(JSON.stringify(fila))) {
          ids.add(id);
          encontrados++;
        }
      }
      porTabla[nombre] = encontrados;
    } catch (e) {
      // Una tabla que no se puede leer deja de aportar referencias, y eso
      // volvería huérfanas imágenes que sí se usan. Se corta: mejor no borrar
      // nada que borrar de más.
      throw new Error(
        `No se pudo leer la tabla ${nombre}, así que el escaneo está incompleto y no se puede borrar con seguridad. Detalle: ${(e as Error).message}`
      );
    }
  }

  return { ids, porTabla };
}

/** Todo lo que hay en Cloudinary, no solo una carpeta. */
export async function listarTodo(): Promise<RecursoCloudinary[]> {
  configurar();
  const todos: RecursoCloudinary[] = [];
  let cursor: string | undefined;
  for (let pagina = 0; pagina < 40; pagina++) {
    const resp: any = await cloudinary.api.resources({
      type: 'upload',
      max_results: 500,
      ...(cursor ? { next_cursor: cursor } : {}),
    });
    for (const r of resp?.resources || []) {
      todos.push({
        public_id: r.public_id,
        created_at: r.created_at,
        bytes: r.bytes,
        secure_url: r.secure_url,
      });
    }
    cursor = resp?.next_cursor;
    if (!cursor) break;
  }
  return todos;
}

export interface ResultadoAuditoria {
  modo: 'reporte' | 'borrar';
  totalEnCloudinary: number;
  enUso: number;
  recientes: number;
  intocables: number;
  candidatas: number;
  mbRecuperables: number;
  referenciasPorTabla: Record<string, number>;
  lista: Candidata[];
  borradas: number;
  mbLiberados: number;
  mensaje: string;
}

export async function auditar(
  modo: 'reporte' | 'borrar' = 'reporte',
  diasDeGracia: number = DIAS_DE_GRACIA,
  esperadas?: number
): Promise<ResultadoAuditoria> {
  const [recursos, referencias] = await Promise.all([listarTodo(), idsReferenciados()]);
  const c = clasificar(recursos, referencias.ids, Date.now(), diasDeGracia);
  const mb = (n: number) => Math.round((n / 1024 / 1024) * 10) / 10;

  const base = {
    totalEnCloudinary: recursos.length,
    enUso: c.enUso,
    recientes: c.recientes,
    intocables: c.intocables,
    candidatas: c.candidatas.length,
    mbRecuperables: mb(c.bytesCandidatas),
    referenciasPorTabla: referencias.porTabla,
    lista: c.candidatas,
  };

  if (modo === 'reporte') {
    return {
      ...base, modo, borradas: 0, mbLiberados: 0,
      mensaje: `${c.candidatas.length} imágenes sobran de ${recursos.length}. Liberarían ${mb(c.bytesCandidatas)} MB. ${c.enUso} están en uso y ${c.recientes} son recientes. Revisa la lista y vuelve a llamar con modo 'borrar' y esperadas=${c.candidatas.length}.`,
    };
  }

  // El seguro: borrar exige repetir el número que dio el reporte. Si entre el
  // reporte y el borrado alguien subió o borró algo, el número no cuadra y no
  // se toca nada. Sin esto, revisar una lista de 50 y acabar borrando 5000 es
  // un accidente de una sola llamada.
  if (esperadas === undefined || esperadas !== c.candidatas.length) {
    return {
      ...base, modo, borradas: 0, mbLiberados: 0,
      mensaje: `No se borró nada. El reporte decía ${esperadas ?? 'nada'} y ahora hay ${c.candidatas.length}. Vuelve a correr el reporte y revisa antes de borrar.`,
    };
  }

  configurar();
  let borradas = 0;
  for (let i = 0; i < c.candidatas.length; i += 100) {
    const lote = c.candidatas.slice(i, i + 100).map((x) => x.public_id);
    try {
      const resp: any = await cloudinary.api.delete_resources(lote);
      borradas += Object.values(resp?.deleted || {}).filter((v) => v === 'deleted').length;
    } catch (e) {
      console.error('[Auditoría] Falló un lote, se sigue con el resto:', e);
    }
  }

  return {
    ...base, modo, borradas, mbLiberados: mb(c.bytesCandidatas),
    mensaje: `${borradas} imágenes borradas, ${mb(c.bytesCandidatas)} MB liberados.`,
  };
}
