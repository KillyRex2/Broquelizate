// src/actions/auth/register.action.ts
//
// Crear una cuenta, en dos pasos: pedirla y confirmarla desde el correo.
//
// La cuenta no existe hasta que se confirma. Importa porque los pedidos se ligan
// por correo: quien se registraba con el correo de otra persona veía sus compras,
// con nombre, teléfono y domicilio, sin que nadie comprobara que era suyo.
import { defineAction, ActionError } from 'astro:actions';
import { db, User, eq, sql, Role } from 'astro:db';
import { z } from 'astro:schema';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { abrir, sellar } from '@/utils/enlaces';
import { ipDe, puedePedirCorreo } from '@/utils/login-throttle';
import { errorDePassword } from '@/utils/password';
import { sendCuentaExistente, sendConfirmarCuenta } from '@/utils/email';
import { correoNoEnviado, correoValido, demasiadosCorreos, sitio } from './_correo';

const UN_DIA = 24 * 60;

const buscarPorCorreo = (email: string) =>
  db.select({ id: User.id }).from(User).where(sql`lower(${User.email}) = ${email}`).get();

export const registerUser = defineAction({
  accept: 'form',
  input: z.object({
    name: z.string().trim().min(2, 'El nombre debe tener al menos 2 caracteres').max(80, 'El nombre es demasiado largo'),
    email: correoValido,
    password: z.string().superRefine((v, ctx) => {
      const error = errorDePassword(v);
      if (error) ctx.addIssue({ code: 'custom', message: error });
    }),
  }),
  handler: async ({ name, email, password }, context) => {
    if (!(await puedePedirCorreo(email, ipDe(context.request)))) throw demasiadosCorreos();

    // El hash se calcula siempre: así tarda lo mismo exista o no la cuenta.
    const [existe, hash] = await Promise.all([buscarPorCorreo(email), bcrypt.hash(password, 10)]);

    // Se contesta igual en los dos casos. Decir "ese correo ya está registrado"
    // permite averiguar quién tiene cuenta; al dueño se le explica en su correo.
    const enviado = existe
      ? await sendCuentaExistente(email, `${sitio(context.url)}/login`, `${sitio(context.url)}/recuperar-contrasena`)
      : await sendConfirmarCuenta(
          email,
          `${sitio(context.url)}/confirmar-cuenta?token=${sellar('confirmar-cuenta', { name, email, hash }, UN_DIA)}`,
        );
    if (!enviado) throw correoNoEnviado();
    return { success: true };
  },
});

export const confirmAccount = defineAction({
  accept: 'form',
  input: z.object({ token: z.string() }),
  handler: async ({ token }) => {
    const datos = abrir('confirmar-cuenta', token);
    if (!datos) {
      throw new ActionError({ code: 'BAD_REQUEST', message: 'Este enlace ya venció. Regístrate otra vez y te mandamos uno nuevo.' });
    }
    if (await buscarPorCorreo(datos.email!)) return { email: datos.email! };

    const rol = await db.select().from(Role).where(eq(Role.name, 'client')).get();
    if (!rol) {
      console.error("Registro: no existe el rol 'client' en la tabla Role");
      throw new ActionError({ code: 'INTERNAL_SERVER_ERROR', message: 'No pudimos crear tu cuenta. Escríbenos y lo resolvemos.' });
    }
    await db.insert(User).values({
      id: randomUUID(), name: datos.name!, email: datos.email!, password: datos.hash!, createdAt: new Date(), rol: rol.id,
    } as any).onConflictDoNothing(); // doble clic en el botón
    return { email: datos.email! };
  },
});
