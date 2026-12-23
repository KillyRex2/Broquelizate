// src/utils/password.ts
//
// Las reglas de una contraseña, iguales en el registro, al cambiarla y al
// recuperarla. Se carga en el servidor y en el navegador.

export const REGLAS_DE_PASSWORD = 'Mínimo 8 caracteres, con mayúscula, minúscula y número.';

/** Qué le falta, o null si está bien. */
export function errorDePassword(password: string): string | null {
  if (password.length < 8) return 'Mínimo 8 caracteres';
  // bcrypt solo mira los primeros 72 bytes: más largo, el resto no contaría.
  if (new TextEncoder().encode(password).length > 72) return 'Es demasiado larga. Usa máximo 72 caracteres';
  // \p{L}: la Ñ y las vocales con acento también son letras.
  if (!/\p{Ll}/u.test(password) || !/\p{Lu}/u.test(password) || !/\d/.test(password)) {
    return 'Usa al menos una mayúscula, una minúscula y un número';
  }
  return null;
}
