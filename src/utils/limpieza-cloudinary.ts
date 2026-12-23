// src/utils/limpieza-cloudinary.ts
//
// Borra las imágenes que mandaron las clientas y nunca terminaron en un
// pedido.
//
// ── De dónde sale la basura ──
//
// La pantalla de personalización sube la imagen a Cloudinary en el momento en
// que la clienta la elige, mucho antes de que pague. La mayoría de quienes
// suben una imagen no compran: prueban, se arrepienten, cambian de pieza,
// cierran la pestaña. Cada una de esas pruebas queda guardada para siempre.
// Como el plan de Cloudinary tiene tope, el día que se llena la tienda deja de
// poder subir fotos de producto nuevas.
//
// ── Por qué no se podía limpiar antes ──
//
// Todo caía en la raíz de Cloudinary, revuelto: las fotos del catálogo y las
// imágenes de las clientas, sin nada que las distinguiera. Por eso este
// archivo llega junto con el cambio que manda lo de las clientas a su propia
// carpeta. Solo se mira dentro de esa carpeta: una foto de producto nunca
// entra en el conjunto de candidatas, pase lo que pase con el resto de la
// lógica.
//
// ── Las dos condiciones para borrar ──
//
// Una imagen se borra solo si cumple las DOS:
//
//   · No aparece en ningún pedido. Si está en order_items —en
//     customizationData, o en engraving, que es donde la guarda el grabado
//     láser— es parte de una venta real y se queda para siempre: la dueña
//     necesita verla para fabricar la pieza, y la clienta para reclamar.
//   · Tiene más días que el periodo de gracia. Entre que alguien sube su
//     imagen y paga pueden pasar semanas, con el carrito guardado en una
//     cookie. Borrar en ese hueco deja un pedido con una imagen rota, que es
//     peor que el espacio que se ahorra.
//
// Por eso el modo por omisión es 'reporte': dice qué borraría y no borra nada.

import { v2 as cloudinary } from 'cloudinary';
import { db, order_items } from 'astro:db';
import { CARPETA_PERSONALIZACION, publicIdDesdeUrl } from './subida-publica';
import { CART_IMAGE_GRACE_DAYS } from './cart-lifetime';

/**
 * Configurar al importar haría que cargar este archivo exigiera las variables
 * de entorno aunque solo se use una función pura. Solo lo llama lo que de
 * verdad habla con Cloudinary.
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
 * Sale de lo que dura el carrito (ver cart-lifetime). Eran siete días contra
 * una cookie de treinta: a la segunda semana la imagen se podía borrar con el
 * carrito todavía vivo, y el pedido llegaba al taller con la imagen rota.
 */
export const HORAS_DE_GRACIA = 24 * CART_IMAGE_GRACE_DAYS;

export interface RecursoCloudinary {
  public_id: string;
  created_at: string;
  bytes: number;
  secure_url?: string;
}

export interface Decision {
  aBorrar: RecursoCloudinary[];
  enUso: number;
  muyNuevas: number;
  bytesALiberar: number;
}

/**
 * Qué borrar. Sin red y sin base: así se puede probar.
 *
 * `idsEnUso` son los identificadores (no las URLs) de las imágenes que
 * aparecen en algún pedido. Se comparan identificadores y no URLs porque una
 * misma imagen puede estar guardada con transformaciones distintas, y entonces
 * dos textos distintos señalan al mismo archivo.
 */
export function decidirQueBorrar(
  recursos: RecursoCloudinary[],
  idsEnUso: Set<string>,
  ahoraMs: number,
  horasDeGracia: number = HORAS_DE_GRACIA
): Decision {
  const limite = ahoraMs - horasDeGracia * 60 * 60 * 1000;
  const aBorrar: RecursoCloudinary[] = [];
  let enUso = 0;
  let muyNuevas = 0;

  for (const r of recursos) {
    if (!r?.public_id) continue;

    // Cinturón además de los tirantes: aunque la consulta pida solo esta
    // carpeta, nada que esté fuera de ella se borra desde aquí.
    if (!r.public_id.startsWith(CARPETA_PERSONALIZACION + '/')) continue;

    if (idsEnUso.has(r.public_id)) { enUso++; continue; }

    const creada = Date.parse(r.created_at);
    // Sin fecha legible se conserva: no se borra lo que no se puede fechar.
    // En el borde exacto también se conserva: ante la duda, un día más de
    // espacio cuesta menos que una imagen borrada de más.
    if (!Number.isFinite(creada) || creada >= limite) { muyNuevas++; continue; }

    aBorrar.push(r);
  }

  return {
    aBorrar,
    enUso,
    muyNuevas,
    bytesALiberar: aBorrar.reduce((t, r) => t + (Number(r.bytes) || 0), 0),
  };
}

/**
 * Saca los identificadores de imagen que aparecen en los pedidos.
 *
 * customizationData es texto JSON y su forma ha cambiado con el tiempo, así
 * que en vez de recorrer una estructura concreta se buscan URLs de Cloudinary
 * en el texto. Es deliberado: si mañana cambia la forma del JSON, esto sigue
 * protegiendo las imágenes. Equivocarse aquí significa borrar la imagen de un
 * pedido real.
 */
export function idsEnTexto(texto: string | null | undefined): string[] {
  if (!texto) return [];

  // La coma NO corta la URL. Una URL de Cloudinary con transformaciones trae
  // comas dentro ('/c_fill,w_200/'), y cortar ahí devolvía 'c_fill' como
  // identificador: la imagen real quedaba sin reconocer y la limpieza la
  // habría borrado aunque estuviera vendida. Dentro de un JSON la URL siempre
  // va entre comillas, así que lo que la termina son las comillas, un espacio
  // o la barra de escape.
  const urls = texto.match(/https?:\/\/[^"'\s\\]+/g) || [];

  const ids: string[] = [];
  for (const u of urls) {
    // Puntuación pegada al final cuando la URL venía suelta en el texto.
    const limpia = u.replace(/[),\]}]+$/, '');
    const id = publicIdDesdeUrl(limpia);
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * Las DOS columnas donde un pedido guarda imágenes. `engraving` está marcada
 * como obsoleta, pero create-order la sigue escribiendo y en pedidos viejos es
 * la única copia. Mirar solo customizationData dejaba esas imágenes como
 * huérfanas: la limpieza las habría borrado estando vendidas.
 */
async function idsUsadosEnPedidos(): Promise<Set<string>> {
  const filas = await db
    .select({ personalizacion: order_items.customizationData, grabado: order_items.engraving })
    .from(order_items);
  const ids = new Set<string>();
  for (const f of filas) {
    for (const id of idsEnTexto(f.personalizacion)) ids.add(id);
    for (const id of idsEnTexto(f.grabado)) ids.add(id);
  }
  return ids;
}

async function listarCarpeta(): Promise<RecursoCloudinary[]> {
  configurar();
  const todos: RecursoCloudinary[] = [];
  let cursor: string | undefined;
  // Tope de seguridad: 20 páginas de 500 son 10 000 imágenes. Más que eso y el
  // problema no es la limpieza.
  for (let pagina = 0; pagina < 20; pagina++) {
    const resp: any = await cloudinary.api.resources({
      type: 'upload',
      prefix: CARPETA_PERSONALIZACION + '/',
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

export interface Resultado {
  revisadas: number;
  enUso: number;
  muyNuevas: number;
  huerfanas: number;
  /** Lo que pesan las huérfanas: lo que se puede liberar. */
  bytesHuerfanas: number;
  borradas: number;
  /** Lo que pesaban las que Cloudinary confirmó borradas. */
  bytesLiberados: number;
  modo: 'reporte' | 'borrar';
  ejemplos: string[];
}

/**
 * Pasa la limpieza.
 *
 * En modo 'reporte' no se borra nada: solo se cuenta. Es el modo por omisión
 * a propósito — la primera vez conviene mirar el número antes de dejarlo
 * borrar.
 */
export async function limpiar(
  modo: 'reporte' | 'borrar' = 'reporte',
  horasDeGracia: number = HORAS_DE_GRACIA
): Promise<Resultado> {
  const [recursos, idsEnUso] = await Promise.all([listarCarpeta(), idsUsadosEnPedidos()]);
  const decision = decidirQueBorrar(recursos, idsEnUso, Date.now(), horasDeGracia);

  let borradas = 0;
  let bytesLiberados = 0;
  if (modo === 'borrar' && decision.aBorrar.length) {
    configurar();
    const peso = new Map(decision.aBorrar.map((r) => [r.public_id, Number(r.bytes) || 0]));
    // De 100 en 100, que es el tope de delete_resources.
    for (let i = 0; i < decision.aBorrar.length; i += 100) {
      const lote = decision.aBorrar.slice(i, i + 100).map((r) => r.public_id);
      try {
        const resp: any = await cloudinary.api.delete_resources(lote);
        for (const [id, estado] of Object.entries(resp?.deleted || {})) {
          if (estado !== 'deleted') continue;
          borradas++;
          bytesLiberados += peso.get(id) ?? 0;
        }
      } catch (e) {
        console.error('[Limpieza] Falló un lote, se sigue con el resto:', e);
      }
    }
  }

  return {
    revisadas: recursos.length,
    enUso: decision.enUso,
    muyNuevas: decision.muyNuevas,
    huerfanas: decision.aBorrar.length,
    bytesHuerfanas: decision.bytesALiberar,
    borradas,
    bytesLiberados,
    modo,
    ejemplos: decision.aBorrar.slice(0, 5).map((r) => r.public_id),
  };
}
