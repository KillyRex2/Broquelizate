// src/utils/auth-form.ts
//
// Envío de los formularios de la cuenta: bloquea el botón mientras responde y
// enseña el error junto al formulario.

/** El primer mensaje útil: el del campo que falló, o el general. */
export function mensajeDeError(error: any): string {
  const deCampo = error?.fields && (Object.values(error.fields) as string[][]).flat().find(Boolean);
  return deCampo || error?.message || 'No pudimos completar la solicitud. Intenta de nuevo.';
}

export function alEnviar<T>(
  form: HTMLFormElement,
  accion: (datos: FormData) => Promise<{ data?: T; error?: unknown }>,
  alTerminar: (data: T) => void,
  revisar?: (datos: FormData) => string | null,
) {
  const boton = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const aviso = form.querySelector<HTMLElement>('[role=alert]')!;
  const texto = boton.textContent;

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const datos = new FormData(form);
    aviso.textContent = revisar?.(datos) ?? '';
    if (aviso.textContent) return;

    boton.disabled = true;
    boton.textContent = 'Un momento…';
    try {
      const { data, error } = await accion(datos);
      if (error) aviso.textContent = mensajeDeError(error);
      else return alTerminar(data as T);
    } catch {
      aviso.textContent = 'No hay conexión con el servidor. Revisa tu internet e intenta de nuevo.';
    }
    boton.disabled = false;
    boton.textContent = texto;
  });
}

/** El correo viaja al login por aquí y no en la dirección, que lee el píxel. */
const CORREO = 'cuenta-correo';
export const recordarCorreo = (email: string) => { try { sessionStorage.setItem(CORREO, email); } catch {} };
export const correoRecordado = (): string => {
  try {
    const email = sessionStorage.getItem(CORREO) ?? '';
    sessionStorage.removeItem(CORREO);
    return email;
  } catch { return ''; }
};
