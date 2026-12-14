// src/utils/subida-publica.ts
//
// Reglas para las subidas de imagen que hace una clienta SIN cuenta.
//
// Hasta ahora estas subidas estaban marcadas como "solo admin", así que
// ninguna clienta podía mandar su imagen para grabado: recibía un 403. El
// arreglo no es quitar la guarda y ya, porque eso deja un endpoint que
// cualquiera en internet puede usar para llenar Cloudinary con lo que se le
// antoje. Lo que se quita es la sesión; lo que se pone en su lugar es esto.
//
// ── Por qué no basta con mirar file.type ──
//
// El navegador manda el tipo que se le dé la gana: un .exe renombrado a .jpg
// llega como image/jpeg. La única forma de saber qué es un archivo es abrirlo
// y mirar sus primeros bytes, que es lo que hace tipoRealDeImagen. Cloudinary
// de todos modos rechazaría un binario raro, pero entonces el gasto ya se
// hizo: se subió el archivo entero a través de la función de Netlify.
//
// ── Por qué todo va a una carpeta aparte ──
//
// Hoy las fotos de producto y las imágenes que mandan las clientas caen
// revueltas en la raíz de Cloudinary, sin forma de distinguirlas. Eso vuelve
// imposible limpiar: no puedes borrar lo que no puedes identificar. A partir
// de aquí lo de las clientas vive en su propia carpeta, y de ahí sale el
// borrado de huérfanas (ver utils/limpieza-cloudinary).
//
// Esa carpeta también es lo que hace seguro el borrado desde la tienda. La
// pantalla de personalización borra la imagen anterior cuando la clienta
// cambia de opinión, y esa acción ahora es pública: sin este límite,
// cualquiera podría mandar la URL de una foto de producto y dejar el catálogo
// sin imágenes.

export const CARPETA_PERSONALIZACION = 'broquelizate/personalizacion';

/** Etiqueta en Cloudinary; la limpieza la usa como segundo criterio. */
export const ETIQUETA_PERSONALIZACION = 'personalizacion-cliente';

/**
 * Tope del servidor, por debajo del límite de ~6 MB que tiene una función de
 * Netlify. Pasado ese límite la petición no devuelve un error claro: devuelve
 * un 500 o un 502 que no explica nada. Con el redimensionado del navegador una
 * foto normal baja muy por debajo de esto, así que este tope solo lo toca
 * quien manda algo raro.
 */
export const LIMITE_BYTES = 5 * 1024 * 1024;

export const TIPOS_PERMITIDOS = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
export type TipoImagen = (typeof TIPOS_PERMITIDOS)[number];

function empiezaCon(bytes: Uint8Array, firma: number[], desde = 0): boolean {
  if (bytes.length < desde + firma.length) return false;
  return firma.every((b, i) => bytes[desde + i] === b);
}

function textoEn(bytes: Uint8Array, desde: number, largo: number): string {
  if (bytes.length < desde + largo) return '';
  let s = '';
  for (let i = desde; i < desde + largo; i++) s += String.fromCharCode(bytes[i]!);
  return s;
}

/**
 * Qué es el archivo DE VERDAD, según sus primeros bytes.
 *
 * Devuelve null si no es ninguna de las cuatro imágenes que aceptamos. No se
 * mira la extensión ni lo que diga el navegador.
 */
export function tipoRealDeImagen(bytes: Uint8Array): TipoImagen | null {
  // JPEG: FF D8 FF
  if (empiezaCon(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (empiezaCon(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  // GIF: "GIF87a" o "GIF89a"
  const gif = textoEn(bytes, 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  // WebP: "RIFF" ---- "WEBP"
  if (textoEn(bytes, 0, 4) === 'RIFF' && textoEn(bytes, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}

export interface Veredicto {
  ok: boolean;
  /** Mensaje para la clienta. En español y sin jerga: lo lee ella, no un log. */
  motivo?: string;
  tipo?: TipoImagen;
}

/**
 * Revisa una subida antes de mandarla a Cloudinary.
 *
 * `tiposDelCampo` son los que el admin configuró para ese campo; si no hay,
 * valen los cuatro. Se cruza con lo que el archivo es de verdad: si el admin
 * solo acepta PNG y llega un JPEG legítimo, se rechaza igual.
 */
export function revisarImagen(
  bytes: Uint8Array,
  tamaño: number,
  tiposDelCampo?: string[] | null,
  limiteDelCampoMB?: number | null
): Veredicto {
  if (!tamaño || tamaño === 0) return { ok: false, motivo: 'El archivo llegó vacío.' };

  const limiteBytes = Math.min(
    LIMITE_BYTES,
    limiteDelCampoMB && limiteDelCampoMB > 0 ? limiteDelCampoMB * 1024 * 1024 : LIMITE_BYTES
  );
  if (tamaño > limiteBytes) {
    const mb = Math.round((limiteBytes / 1024 / 1024) * 10) / 10;
    return { ok: false, motivo: `La imagen no debe pesar más de ${mb} MB.` };
  }

  const tipo = tipoRealDeImagen(bytes);
  if (!tipo) {
    return { ok: false, motivo: 'Ese archivo no es una imagen. Usa JPG, PNG, WEBP o GIF.' };
  }

  const permitidos = (tiposDelCampo && tiposDelCampo.length ? tiposDelCampo : [...TIPOS_PERMITIDOS])
    .filter((t) => (TIPOS_PERMITIDOS as readonly string[]).includes(t));

  if (permitidos.length && !permitidos.includes(tipo)) {
    const legibles = permitidos.map((t) => t.split('/')[1]?.toUpperCase()).join(', ');
    return { ok: false, motivo: `Formato no soportado. Usa: ${legibles}` };
  }

  return { ok: true, tipo };
}

/**
 * El identificador que Cloudinary usa para borrar, sacado de la URL.
 *
 * La versión anterior hacía url.split('/').pop() y quitaba la extensión. Eso
 * funciona solo mientras todo viva en la raíz: en cuanto una imagen está en
 * una carpeta, el identificador real incluye la carpeta y ese atajo devuelve
 * el nombre suelto, con lo que el borrado no encuentra nada y falla en
 * silencio. Aquí se toma todo lo que va después del segmento de versión.
 */
export function publicIdDesdeUrl(url: string): string | null {
  if (!url || typeof url !== 'string') return null;
  try {
    const sinParametros = url.split('?')[0]!;
    const marca = '/upload/';
    const i = sinParametros.indexOf(marca);
    if (i === -1) return null;

    let resto = sinParametros.slice(i + marca.length);

    // Puede traer transformaciones y/o la versión: .../upload/c_fill,w_200/v173.../carpeta/nombre.jpg
    const partes = resto.split('/');
    const iVersion = partes.findIndex((p) => /^v\d+$/.test(p));
    const desde = iVersion >= 0 ? iVersion + 1 : 0;
    const camino = partes.slice(desde).join('/');
    if (!camino) return null;

    // Quitar solo la última extensión, nunca puntos del nombre o la carpeta.
    const ultimaBarra = camino.lastIndexOf('/');
    const ultimoPunto = camino.lastIndexOf('.');
    const sinExtension = ultimoPunto > ultimaBarra ? camino.slice(0, ultimoPunto) : camino;

    return sinExtension || null;
  } catch {
    return null;
  }
}

/**
 * ¿Esta URL es una imagen que subió una clienta?
 *
 * Es la condición para dejar que la tienda la borre. Sin esto, la acción de
 * borrar —que ahora es pública— aceptaría la URL de cualquier foto del
 * catálogo.
 */
export function esDePersonalizacion(url: string): boolean {
  const id = publicIdDesdeUrl(url);
  return !!id && id.startsWith(CARPETA_PERSONALIZACION + '/');
}
