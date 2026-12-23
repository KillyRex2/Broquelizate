// src/actions/newsletter/newsletter.action.ts
//
// Suscripción al boletín, en dos pasos: pedirla y confirmarla desde el correo.
//
// Antes no se guardaba a nadie. El formulario del pie decía "¡Suscrito!" sin
// mandar nada, y el de la portada usaba el remitente de pruebas de Resend, que
// solo entrega a la dueña de la cuenta: fallaba y contestaba que todo salió bien.
//
// Quienes confirman quedan en Contactos de Resend. Desde ahí la tienda manda sus
// correos (Broadcasts), que ya llevan el enlace para darse de baja.
import { defineAction, ActionError } from 'astro:actions';
import { z } from 'astro:schema';
import { correoNoEnviado, correoValido, demasiadosCorreos, sitio } from '../auth/_correo';
import { avisarSuscripcion, guardarEnBoletin, sendConfirmarBoletin } from '@/utils/email';
import { abrir, sellar } from '@/utils/enlaces';
import { ipDe, puedePedirCorreo } from '@/utils/login-throttle';

const UNA_SEMANA = 7 * 24 * 60;

export const subscribeToNewsletter = defineAction({
  accept: 'form',
  input: z.object({ email: correoValido }),
  handler: async ({ email }, context) => {
    if (!(await puedePedirCorreo(email, ipDe(context.request)))) throw demasiadosCorreos();
    // Sin confirmar, cualquiera podría suscribir a otra persona.
    const token = sellar('boletin', { email }, UNA_SEMANA);
    if (!(await sendConfirmarBoletin(email, `${sitio(context.url)}/confirmar-suscripcion?token=${token}`))) throw correoNoEnviado();
    return { success: true };
  },
});

export const confirmNewsletter = defineAction({
  accept: 'form',
  input: z.object({ token: z.string() }),
  handler: async ({ token }) => {
    const email = abrir('boletin', token)?.email;
    if (!email) {
      throw new ActionError({ code: 'BAD_REQUEST', message: 'Este enlace ya venció. Suscríbete otra vez y te mandamos uno nuevo.' });
    }
    // Si no se pudo guardar, el aviso a la tienda lo dice: nadie se pierde.
    const guardada = await guardarEnBoletin(email);
    const avisada = await avisarSuscripcion(email, guardada);
    if (!guardada && !avisada) throw correoNoEnviado();
    return { success: true };
  },
});
