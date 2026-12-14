// src/actions/admin/limpieza.action.ts
//
// Botón para liberar espacio en Cloudinary borrando las imágenes que subieron
// clientas y nunca llegaron a un pedido. La lógica está en
// utils/limpieza-cloudinary; aquí solo va la guarda y los límites de entrada.

import { defineAction, type ActionAPIContext } from 'astro:actions';
import { z } from 'astro:schema';
import { assertAdmin } from '../_guard';
import { limpiar, HORAS_DE_GRACIA } from '@/utils/limpieza-cloudinary';

export const limpiarImagenesHuerfanas = defineAction({
  accept: 'json',
  input: z.object({
    // 'reporte' por omisión: la primera vez conviene ver el número antes de
    // dejar que borre.
    modo: z.enum(['reporte', 'borrar']).default('reporte'),
    // El mínimo de 24 h no es negociable desde fuera: por debajo se empiezan a
    // borrar imágenes de carritos que todavía pueden convertirse en venta.
    horasDeGracia: z.coerce.number().int().min(24).max(24 * 90).default(HORAS_DE_GRACIA),
  }),
  handler: async ({ modo, horasDeGracia }, context: ActionAPIContext) => {
    assertAdmin(context);

    const r = await limpiar(modo, horasDeGracia);
    const mb = Math.round((r.bytesLiberados / 1024 / 1024) * 10) / 10;

    return {
      success: true,
      ...r,
      mensaje:
        modo === 'reporte'
          ? `${r.huerfanas} imágenes se pueden borrar de ${r.revisadas} revisadas. ${r.enUso} están en pedidos y ${r.muyNuevas} son muy recientes.`
          : `${r.borradas} imágenes borradas, ${mb} MB liberados.`,
    };
  },
});
