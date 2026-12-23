// src/actions/admin/limpieza.action.ts
//
// Botón para liberar espacio en Cloudinary borrando las imágenes que subieron
// clientas y nunca llegaron a un pedido. La lógica está en
// utils/limpieza-cloudinary; aquí solo va la guarda y los límites de entrada.

import { defineAction, type ActionAPIContext } from 'astro:actions';
import { z } from 'astro:schema';
import { assertAdmin } from '../_guard';
import { limpiar, HORAS_DE_GRACIA } from '@/utils/limpieza-cloudinary';
import { auditar, DIAS_DE_GRACIA } from '@/utils/auditoria-cloudinary';
import { CART_COOKIE_DAYS } from '@/utils/cart-lifetime';

export const limpiarImagenesHuerfanas = defineAction({
  accept: 'json',
  input: z.object({
    // 'reporte' por omisión: la primera vez conviene ver el número antes de
    // dejar que borre.
    modo: z.enum(['reporte', 'borrar']).default('reporte'),
    // El mínimo no es negociable desde fuera: por debajo de lo que dura la
    // cookie se borran imágenes de carritos que todavía pueden ser una venta.
    horasDeGracia: z.coerce.number().int().min(24 * CART_COOKIE_DAYS).max(24 * 365).default(HORAS_DE_GRACIA),
  }),
  handler: async ({ modo, horasDeGracia }, context: ActionAPIContext) => {
    assertAdmin(context);

    const r = await limpiar(modo, horasDeGracia);
    const mb = Math.round((r.bytesLiberados / 1024 / 1024) * 10) / 10;

    return {
      success: true,
      ...r,
      diasDeGracia: Math.round(horasDeGracia / 24),
      mensaje:
        modo === 'reporte'
          ? `${r.huerfanas} imágenes se pueden borrar de ${r.revisadas} revisadas. ${r.enUso} están en pedidos y ${r.muyNuevas} son muy recientes.`
          : `${r.borradas} imágenes borradas, ${mb} MB liberados.`,
    };
  },
});

/**
 * El montón viejo: lo que estaba en Cloudinary antes de que las imágenes de
 * las clientas tuvieran carpeta propia.
 *
 * Aquí las fotos del catálogo y las pruebas de las clientas están revueltas,
 * así que el único criterio es "nadie la referencia". Eso lo vuelve mucho más
 * delicado que la limpieza normal, y por eso borrar exige repetir el número
 * exacto que devolvió el reporte (ver utils/auditoria-cloudinary).
 */
export const auditarCloudinary = defineAction({
  accept: 'json',
  input: z.object({
    modo: z.enum(['reporte', 'borrar']).default('reporte'),
    diasDeGracia: z.coerce.number().int().min(CART_COOKIE_DAYS).max(365).default(DIAS_DE_GRACIA),
    /** Obligatorio para borrar: el número que dio el reporte. */
    esperadas: z.coerce.number().int().min(0).optional(),
    /** El reporte completo puede ser largo; por omisión solo van 50 ejemplos. */
    listaCompleta: z.boolean().default(false),
  }),
  handler: async ({ modo, diasDeGracia, esperadas, listaCompleta }, context: ActionAPIContext) => {
    assertAdmin(context);

    const r = await auditar(modo, diasDeGracia, esperadas);
    return {
      success: true,
      ...r,
      lista: listaCompleta ? r.lista : r.lista.slice(0, 50),
      listaRecortada: !listaCompleta && r.lista.length > 50,
    };
  },
});
