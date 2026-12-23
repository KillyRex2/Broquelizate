// src/utils/enlaces.ts
//
// Los enlaces que se mandan por correo: confirmar una cuenta y cambiar la
// contraseña.
//
// El enlace lleva dentro todo lo que hace falta, cifrado con AUTH_SECRET (AES-GCM,
// que además detecta si alguien lo modificó). Así no hay tabla de tokens que
// migrar en Turso ni que limpiar, y un enlace vencido simplemente deja de abrir.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export type Proposito = 'confirmar-cuenta' | 'cambiar-contrasena' | 'boletin';

/** Cada propósito tiene su llave: un enlace para una cosa no abre otra. */
function llave(proposito: Proposito): Buffer {
  const secreto = import.meta.env.AUTH_SECRET || process.env.AUTH_SECRET;
  if (!secreto) throw new Error('AUTH_SECRET no está configurada');
  return createHash('sha256').update(`broquelizate:${proposito}:${secreto}`).digest();
}

export function sellar(proposito: Proposito, datos: Record<string, string>, minutos: number): string {
  const iv = randomBytes(12);
  const cifrado = createCipheriv('aes-256-gcm', llave(proposito), iv);
  const texto = JSON.stringify({ ...datos, vence: Date.now() + minutos * 60_000 });
  return Buffer.concat([iv, cifrado.update(texto, 'utf8'), cifrado.final(), cifrado.getAuthTag()]).toString('base64url');
}

/** Los datos del enlace, o null si venció, está incompleto o alguien lo tocó. */
export function abrir(proposito: Proposito, token: unknown): Record<string, string> | null {
  if (typeof token !== 'string' || token.length > 2000) return null;
  try {
    const bytes = Buffer.from(token, 'base64url');
    const descifrado = createDecipheriv('aes-256-gcm', llave(proposito), bytes.subarray(0, 12), { authTagLength: 16 });
    descifrado.setAuthTag(bytes.subarray(-16));
    const texto = Buffer.concat([descifrado.update(bytes.subarray(12, -16)), descifrado.final()]).toString('utf8');
    const { vence, ...datos } = JSON.parse(texto);
    return Number(vence) > Date.now() ? datos : null;
  } catch {
    return null;
  }
}

/**
 * Huella de la contraseña guardada (de su hash, nunca de la contraseña).
 *
 * Cambia cuando cambia la contraseña, y de eso se cuelgan dos cosas: el enlace
 * para cambiarla sirve una sola vez, y las sesiones abiertas con la anterior se
 * cierran (ver middleware).
 */
export const huella = (hash: string): string => createHash('sha256').update(hash).digest('hex').slice(0, 16);
