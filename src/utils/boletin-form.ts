// src/utils/boletin-form.ts
//
// Los dos formularios del boletín (portada y pie) hacen lo mismo.
import { actions } from 'astro:actions';
import { Toast } from '@/utils/alerts';
import { mensajeDeError } from '@/utils/auth-form';

export function conectarBoletin(form: HTMLFormElement | null) {
  // Cada navegación vuelve a llamar aquí y el pie puede seguir siendo el mismo.
  if (!form || form.dataset.listo) return;
  form.dataset.listo = '1';
  const boton = form.querySelector<HTMLButtonElement>('button[type=submit]')!;

  form.addEventListener('submit', async e => {
    e.preventDefault();
    boton.disabled = true;
    boton.classList.add('loading');
    const email = String(new FormData(form).get('email')).trim();
    try {
      const { error } = await actions.subscribeToNewsletter(new FormData(form));
      if (error) {
        Toast.error('No se pudo suscribir', mensajeDeError(error));
      } else {
        form.reset();
        Toast.success('Revisa tu correo', `Mandamos un enlace a ${email} para confirmar tu suscripción.`);
      }
    } catch {
      Toast.error('No hay conexión', 'Revisa tu internet e intenta de nuevo.');
    } finally {
      boton.disabled = false;
      boton.classList.remove('loading');
    }
  });
}
