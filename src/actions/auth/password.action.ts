// src/actions/auth/password.action.ts
//
// Recuperar la contraseña: pedir el enlace y elegir una nueva.
import { defineAction, ActionError } from 'astro:actions';
import { db, User, eq, sql } from 'astro:db';
import { z } from 'astro:schema';
import bcrypt from 'bcryptjs';
import { abrir, huella, sellar } from '@/utils/enlaces';
import { ipDe, limpiarIntentos, puedePedirCorreo } from '@/utils/login-throttle';
import { errorDePassword } from '@/utils/password';
import { sendCambiarPassword } from '@/utils/email';
import { correoNoEnviado, correoValido, demasiadosCorreos, sitio } from './_correo';

const MINUTOS = 60;

export const requestPasswordReset = defineAction({
  accept: 'form',
  input: z.object({ email: correoValido }),
  handler: async ({ email }, context) => {
    if (!(await puedePedirCorreo(email, ipDe(context.request)))) throw demasiadosCorreos();

    const user = await db.select().from(User).where(sql`lower(${User.email}) = ${email}`).get();
    // Si no hay cuenta se contesta igual: el formulario no puede servir para
    // averiguar qué correos están dados de alta.
    if (user) {
      const token = sellar('cambiar-contrasena', { id: user.id, huella: huella(user.password) }, MINUTOS);
      if (!(await sendCambiarPassword(user.email, `${sitio(context.url)}/restablecer-contrasena?token=${token}`))) {
        throw correoNoEnviado();
      }
    }
    return { success: true };
  },
});

/** La cuenta a la que pertenece el enlace, o null si ya no sirve. */
export async function cuentaDelEnlace(token: unknown) {
  const datos = abrir('cambiar-contrasena', token);
  if (!datos) return null;
  const user = await db.select().from(User).where(eq(User.id, datos.id!)).get();
  // La huella cambia con la contraseña: usado una vez, el enlace deja de servir.
  return user && huella(user.password) === datos.huella ? user : null;
}

export const resetPassword = defineAction({
  accept: 'form',
  input: z.object({ token: z.string(), password: z.string() }),
  handler: async ({ token, password }, context) => {
    const error = errorDePassword(password);
    if (error) throw new ActionError({ code: 'BAD_REQUEST', message: error });

    const user = await cuentaDelEnlace(token);
    if (!user) {
      throw new ActionError({ code: 'BAD_REQUEST', message: 'Este enlace ya venció o ya se usó. Pide uno nuevo.' });
    }
    await db.update(User)
      .set({ password: await bcrypt.hash(password, 10), updatedAt: new Date() } as any)
      .where(eq(User.id, user.id));

    // Quien olvidó su contraseña suele llegar aquí después de varios intentos.
    await limpiarIntentos(user.email.toLowerCase(), ipDe(context.request));
    return { email: user.email };
  },
});
