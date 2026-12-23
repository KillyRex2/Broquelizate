// src/actions/products/personalizacion.action.ts
//
// Las cuatro acciones que usa una clienta para mandar la imagen que quiere
// grabada en su pieza: subir y quitar, tanto en "Personaliza tu producto"
// como en el grabado láser.
//
// Estaban en el archivo del panel y arrancaban con assertAdmin, así que
// cualquiera que no fuera la dueña de la tienda recibía
// "No tienes permiso para realizar esta acción" y no podía terminar de
// comprar una pieza personalizada. Fueron escritas para el panel y la tienda
// las reutilizó tal cual; la guarda se vino en el paquete.
//
// Quitar la sesión deja un endpoint que cualquiera en internet puede llamar,
// así que en su lugar van cuatro candados, cada uno contra un abuso distinto:
//
//   1. El producto y el campo tienen que existir, y el campo tiene que ser de
//      imagen. Sin esto el endpoint sube cualquier cosa sin relación con la
//      tienda.
//   2. El archivo se comprueba por sus bytes, no por lo que diga el navegador
//      (ver utils/subida-publica).
//   3. Freno por IP, porque lo que está en juego es el plan de Cloudinary
//      (ver utils/subida-throttle).
//   4. Borrar solo se permite dentro de la carpeta de personalización, para
//      que nadie mande la URL de una foto del catálogo y deje la tienda sin
//      imágenes.

import { ImageUpload } from '@/utils/image-upload';
import { ActionError, defineAction, type ActionAPIContext } from 'astro:actions';
import { z } from 'astro:schema';
import { db, eq, Product } from 'astro:db';
import { v4 as UUID } from 'uuid';
import {
  CARPETA_PERSONALIZACION,
  ETIQUETA_PERSONALIZACION,
  esDePersonalizacion,
  revisarImagen,
} from '@/utils/subida-publica';
import { puedeSubir, registrarSubida } from '@/utils/subida-throttle';
import { ipDe } from '@/utils/login-throttle';
import { parseCustomizationFields } from '@/utils/customization';

function malaPeticion(mensaje: string): never {
  throw new ActionError({ code: 'BAD_REQUEST', message: mensaje });
}

/** Comprueba el freno y devuelve la IP para poder anotar después. */
async function pasarElFreno(context: ActionAPIContext): Promise<string> {
  const ip = ipDe(context.request);
  const estado = await puedeSubir(ip);
  if (!estado.permitido) {
    const minutos = Math.max(1, Math.ceil(estado.esperaSegundos / 60));
    throw new ActionError({
      code: 'TOO_MANY_REQUESTS',
      message: `Demasiadas imágenes en poco tiempo. Intenta de nuevo en ${minutos} minutos.`,
    });
  }
  return ip;
}

/** Lee los bytes una sola vez: se necesitan para comprobar y para subir. */
async function bytesDe(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

// ===== SUBIR IMAGEN DE UN CAMPO DE PERSONALIZACIÓN =====
export const uploadCustomizationImage = defineAction({
  accept: 'form',
  input: z.object({
    productId: z.string().min(1, 'ID de producto requerido'),
    fieldId: z.string().min(1, 'ID de campo requerido'),
    imageFile: z.instanceof(File),
  }),
  handler: async (form, context: ActionAPIContext) => {
    const ip = await pasarElFreno(context);
    const imageFile = form.imageFile;
    if (!imageFile || imageFile.size === 0) malaPeticion('No se proporcionó ninguna imagen.');

    const [product] = await db.select().from(Product).where(eq(Product.id, form.productId));
    if (!product) malaPeticion('Producto no encontrado.');

    // Con el mismo lector que la ficha: es quien reparte los ids cuando un
    // producto trae campos repetidos.
    const field = parseCustomizationFields((product as any).customizationFields)
      .find((f) => f.id === form.fieldId);
    if (!field || field.type !== 'image') {
      malaPeticion('Este producto no acepta una imagen en ese campo.');
    }

    const veredicto = revisarImagen(
      await bytesDe(imageFile),
      imageFile.size,
      Array.isArray(field.accept) ? field.accept : null,
      typeof field.maxSize === 'number' ? field.maxSize : null
    );
    if (!veredicto.ok) malaPeticion(veredicto.motivo!);

    await registrarSubida(ip);

    try {
      const imageUrl = await ImageUpload.upload(imageFile, {
        folder: CARPETA_PERSONALIZACION,
        tags: [ETIQUETA_PERSONALIZACION],
        tipoReal: veredicto.tipo,
      });

      return {
        success: true,
        fieldId: form.fieldId,
        imageUrl,
        fileName: imageFile.name,
        fileSize: imageFile.size,
        message: `Imagen para "${field.label}" subida correctamente`,
      };
    } catch (error: any) {
      console.error('[Personalización] Error subiendo a Cloudinary:', error);
      throw new ActionError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'No pudimos guardar tu imagen. Inténtalo otra vez en un momento.',
      });
    }
  },
});

// ===== QUITAR IMAGEN DE UN CAMPO DE PERSONALIZACIÓN =====
export const deleteCustomizationImage = defineAction({
  accept: 'json',
  input: z.object({
    imageUrl: z.string().min(1, 'URL de imagen requerida'),
  }),
  handler: async ({ imageUrl }) => {
    // El candado que hace que esto se pueda abrir al público: solo se borra
    // dentro de la carpeta de personalización. Una URL del catálogo se ignora.
    if (!esDePersonalizacion(imageUrl)) {
      return { success: true, message: 'Imagen quitada' };
    }

    try {
      await ImageUpload.delete(imageUrl);
    } catch (error) {
      // Que no se pueda borrar no debe romperle la pantalla a la clienta: la
      // imagen queda huérfana y la recoge la limpieza (utils/limpieza-cloudinary).
      console.error('[Personalización] Error eliminando:', error);
    }

    return { success: true, message: 'Imagen quitada' };
  },
});

// ===== SUBIR IMAGEN PARA GRABADO LÁSER =====
export const uploadEngravingImage = defineAction({
  accept: 'form',
  input: z.object({
    productId: z.string().min(1, 'ID de producto requerido'),
    imageFile: z.instanceof(File),
  }),
  handler: async (form, context: ActionAPIContext) => {
    const ip = await pasarElFreno(context);
    const imageFile = form.imageFile;
    if (!imageFile || imageFile.size === 0) malaPeticion('No se proporcionó ninguna imagen.');

    const [product] = await db.select().from(Product).where(eq(Product.id, form.productId));
    if (!product) malaPeticion('Producto no encontrado.');

    // Solo se acepta imagen donde la pieza de verdad se puede grabar: o lo
    // permite la columna, o tiene un campo de personalización de tipo imagen.
    let aceptaImagen = Boolean((product as any).allowsEngraving);
    if (!aceptaImagen) {
      try {
        const fields = JSON.parse((product as any).customizationFields || '[]');
        aceptaImagen = Array.isArray(fields) && fields.some((f: any) => f?.type === 'image');
      } catch {
        aceptaImagen = false;
      }
    }
    if (!aceptaImagen) malaPeticion('Esta pieza no admite grabado con imagen.');

    const veredicto = revisarImagen(await bytesDe(imageFile), imageFile.size);
    if (!veredicto.ok) malaPeticion(veredicto.motivo!);

    await registrarSubida(ip);

    try {
      const imageUrl = await ImageUpload.upload(imageFile, {
        folder: CARPETA_PERSONALIZACION,
        tags: [ETIQUETA_PERSONALIZACION],
        tipoReal: veredicto.tipo,
      });

      return {
        success: true,
        engravingId: UUID(),
        imageUrl,
        fileName: imageFile.name,
        fileSize: imageFile.size,
        message: 'Imagen de grabado subida correctamente',
      };
    } catch (error: any) {
      console.error('[Grabado Láser] Error subiendo a Cloudinary:', error);
      throw new ActionError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'No pudimos guardar tu imagen. Inténtalo otra vez en un momento.',
      });
    }
  },
});

// ===== QUITAR IMAGEN DE GRABADO LÁSER =====
export const deleteEngravingImage = defineAction({
  accept: 'json',
  input: z.object({
    imageUrl: z.string().min(1, 'URL de imagen requerida'),
  }),
  handler: async ({ imageUrl }) => {
    if (!esDePersonalizacion(imageUrl)) {
      return { success: true, message: 'Imagen de grabado quitada' };
    }

    try {
      await ImageUpload.delete(imageUrl);
    } catch (error) {
      console.error('[Grabado Láser] Error eliminando:', error);
    }

    return { success: true, message: 'Imagen de grabado quitada' };
  },
});
