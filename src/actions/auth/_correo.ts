// Lo que comparten las acciones que mandan un correo de la cuenta.
import { ActionError } from 'astro:actions';
import { z } from 'astro:schema';

export const correoValido = z.string().trim().toLowerCase().max(200).email('Ingresa un correo válido');

export const sitio = (url: URL): string => (import.meta.env.PUBLIC_SITE_URL || url.origin).replace(/\/+$/, '');

export const demasiadosCorreos = () => new ActionError({
  code: 'TOO_MANY_REQUESTS',
  message: 'Ya te mandamos varios correos. Revisa tu bandeja y el correo no deseado, o espera 15 minutos para pedir otro.',
});

export const correoNoEnviado = () => new ActionError({
  code: 'INTERNAL_SERVER_ERROR',
  message: 'No pudimos mandarte el correo. Intenta de nuevo en unos minutos o escríbenos por WhatsApp.',
});
