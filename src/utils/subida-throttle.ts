// src/utils/subida-throttle.ts
//
// Freno por IP para las subidas de imagen de la tienda.
//
// Estas subidas son anónimas por necesidad: una clienta que quiere grabar una
// foto en su dije no tiene cuenta y no debería tener que hacerse una. Eso
// significa que lo único que separa a una clienta de un script es cuántas
// veces puede hacerlo.
//
// Lo que se protege aquí no es la base de datos sino la cuenta de Cloudinary,
// que tiene un plan con tope. Alguien que descubra el endpoint puede llenarlo
// en una tarde, y cuando se llena deja de aceptar imágenes: en ese momento la
// tienda ya no puede subir fotos de producto nuevas ni las clientas sus
// grabados.
//
// Se reutiliza la tabla LoginAttempt en vez de crear otra. Sus columnas
// (key, failures, windowStart, lockedUntil) son genéricas, y las migraciones
// de este proyecto son manuales: una tabla nueva es un paso más que se puede
// olvidar al desplegar. Las llaves van con prefijo 'subida:' para que no se
// pisen con las del acceso, que usan 'correo|ip' y la ip pelada.
//
// A diferencia del freno de acceso, aquí se cuentan TODOS los intentos, no
// solo los fallidos: el daño lo hacen las subidas que funcionan.

import { db, LoginAttempt } from 'astro:db';
import { eq } from 'drizzle-orm';

const VENTANA_MS = 30 * 60 * 1000;
const BLOQUEO_MS = 30 * 60 * 1000;

/**
 * Holgado a propósito. Una clienta con tres campos de imagen que se arrepiente
 * un par de veces anda por diez; varias clientas tras el mismo NAT de una
 * compañía de celular comparten IP. Lo que esto corta es el script, no a ella.
 */
const MAX_POR_IP = 25;

const PREFIJO = 'subida:';

export interface EstadoSubida {
  permitido: boolean;
  esperaSegundos: number;
}

const LIBRE: EstadoSubida = { permitido: true, esperaSegundos: 0 };

/**
 * ¿Puede subir?
 *
 * Si la base falla se DEJA PASAR, igual que en el freno de acceso. Fallar
 * cerrado aquí significaría que un problema de infraestructura —incluida una
 * migración que no se corrió— deja a la tienda sin poder vender piezas
 * personalizadas. Perder el freno un rato cuesta espacio; fallar cerrado
 * cuesta ventas.
 */
export async function puedeSubir(ip: string): Promise<EstadoSubida> {
  const ahora = Date.now();
  try {
    const [fila] = await db.select().from(LoginAttempt).where(eq(LoginAttempt.key, PREFIJO + ip));
    if (!fila?.lockedUntil) return LIBRE;
    const hasta = new Date(fila.lockedUntil).getTime();
    if (hasta <= ahora) return LIBRE;
    return { permitido: false, esperaSegundos: Math.ceil((hasta - ahora) / 1000) };
  } catch (e) {
    console.error('⚠️ No se pudo consultar el freno de subidas, se deja pasar:', e);
    return LIBRE;
  }
}

/** Suma una subida a la cuenta de esa IP. */
export async function registrarSubida(ip: string): Promise<void> {
  const ahora = Date.now();
  const key = PREFIJO + ip;
  try {
    const [fila] = await db.select().from(LoginAttempt).where(eq(LoginAttempt.key, key));

    const ventanaVencida = fila && ahora - new Date(fila.windowStart).getTime() > VENTANA_MS;
    if (!fila || ventanaVencida) {
      const valores = { key, failures: 1, windowStart: new Date(ahora), lockedUntil: null };
      if (fila) await db.update(LoginAttempt).set(valores as any).where(eq(LoginAttempt.key, key));
      else await db.insert(LoginAttempt).values(valores as any);
      return;
    }

    const cuenta = (fila.failures ?? 0) + 1;
    await db.update(LoginAttempt)
      .set({
        failures: cuenta,
        lockedUntil: cuenta >= MAX_POR_IP ? new Date(ahora + BLOQUEO_MS) : null,
      } as any)
      .where(eq(LoginAttempt.key, key));

    if (cuenta >= MAX_POR_IP) {
      console.warn(`🔒 Subidas bloqueadas ${BLOQUEO_MS / 60000} min para ${ip} (${cuenta} en la ventana)`);
    }
  } catch (e) {
    console.error('⚠️ No se pudo registrar la subida:', e);
  }
}

export { MAX_POR_IP, VENTANA_MS };
