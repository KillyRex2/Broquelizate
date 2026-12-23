// src/actions/_guard.ts
import { ActionError } from 'astro:actions';

// ¿Quien llama es admin? Lo resuelve el middleware contra la base, nunca el
// navegador. Para acciones publicas que ademas usa el panel y que devuelven
// mas datos cuando las llama un admin (el costo, por ejemplo). Sin contexto
// la respuesta es no.
export function isAdminContext(context: any): boolean {
  return context?.locals?.isAdmin === true;
}

// Lanza un error 403 si el usuario no es admin.
// Se llama al inicio del handler de cada action sensible.
//
// Tener sesion NO es ser admin: cualquier clienta registrada tiene sesion.
// En una action de inventario, getSession() a secas no protege nada.
export function assertAdmin(context: any) {
  if (!isAdminContext(context)) {
    throw new ActionError({
      code: 'FORBIDDEN',
      message: 'No tienes permiso para realizar esta acción.',
    });
  }
}