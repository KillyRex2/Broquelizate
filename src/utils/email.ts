// ============================================================
// src/utils/email.ts
//
// Envío de correos con Resend.
//
// Regla de oro: un fallo al enviar correo NUNCA debe romper el
// pedido. El cliente ya pagó; si el correo no sale, se registra
// en los logs y la venta sigue su curso. Por eso todo va
// envuelto en try/catch y las funciones devuelven un booleano
// en vez de lanzar.
// ============================================================

import { Resend } from 'resend';
import {
  orderConfirmationEmail,
  adminNewOrderEmail,
  shippingNotificationEmail,
  contactMessageEmail,
  accountEmail,
  type OrderEmailData,
  type ContactMessageData,
  type AccountEmailData,
} from './email-templates.ts';

const apiKey = import.meta.env.RESEND_API_KEY || process.env.RESEND_API_KEY;

// Remitente. Debe ser de un dominio verificado en Resend; hoy lo está
// send.broquelizate.com.
//
// El respaldo 'onboarding@resend.dev' se ve inofensivo y es una trampa: sí
// manda, pero SOLO a la dirección con la que se registró la cuenta de
// Resend. O sea que en una prueba parece funcionar y a los clientes no les
// llega nada. Si falta EMAIL_FROM, es mejor enterarse.
const FROM = import.meta.env.EMAIL_FROM || 'Broquelizate <pedidos@send.broquelizate.com>';

// A dónde llegan los avisos de venta nueva. El valor real vive en la
// variable de entorno; esto es solo el respaldo si falta.
const ADMIN_EMAIL = import.meta.env.EMAIL_ADMIN || 'broquelizateyu@outlook.com';

const resend = apiKey ? new Resend(apiKey) : null;

async function send(opts: {
  to: string | string[];
  subject: string;
  html: string;
  replyTo?: string;
}): Promise<boolean> {
  if (!resend) {
    console.warn('⚠️ RESEND_API_KEY no configurada: no se envió el correo:', opts.subject);
    return false;
  }

  try {
    const { data, error } = await resend.emails.send({
      from: FROM,
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
      replyTo: opts.replyTo,
    });

    if (error) {
      console.error('❌ Resend rechazó el envío:', error);
      return false;
    }

    console.log('✅ Correo enviado:', { id: data?.id, to: opts.to, subject: opts.subject });
    return true;
  } catch (e) {
    console.error('❌ Error enviando correo:', e);
    return false;
  }
}

/** Confirmación de compra para el cliente */
export async function sendOrderConfirmation(order: OrderEmailData): Promise<boolean> {
  if (!order.customerEmail) {
    console.warn('⚠️ Pedido sin correo de cliente:', order.orderNumber);
    return false;
  }
  return send({
    to: order.customerEmail,
    subject: `Pedido confirmado #${order.orderNumber} · Broquelizate`,
    html: orderConfirmationEmail(order),
    replyTo: ADMIN_EMAIL,
  });
}

/** Aviso de venta nueva para el negocio */
export async function sendAdminNewOrder(order: OrderEmailData): Promise<boolean> {
  return send({
    to: ADMIN_EMAIL,
    subject: `${order.avisos?.length ? '⚠️ Venta por revisar' : '🛍️ Venta nueva'} #${order.orderNumber} · ${order.total.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })}`,
    html: adminNewOrderEmail(order),
    replyTo: order.customerEmail || undefined,
  });
}

/** Aviso de que el pedido ya va en camino */
export async function sendShippingNotification(order: OrderEmailData): Promise<boolean> {
  if (!order.customerEmail || !order.trackingNumber) return false;
  return send({
    to: order.customerEmail,
    subject: `Tu pedido #${order.orderNumber} va en camino 📦`,
    html: shippingNotificationEmail(order),
    replyTo: ADMIN_EMAIL,
  });
}

/**
 * Dispara los dos correos de una compra (cliente + negocio) sin
 * bloquear. Se usa justo después de confirmar el pago.
 */
export async function sendPurchaseEmails(order: OrderEmailData): Promise<void> {
  // Promise.allSettled: si uno falla, el otro se envía igual.
  const results = await Promise.allSettled([
    sendOrderConfirmation(order),
    sendAdminNewOrder(order),
  ]);

  results.forEach((r, i) => {
    if (r.status === 'rejected') {
      console.error(`❌ Correo ${i === 0 ? 'al cliente' : 'al admin'} falló:`, r.reason);
    }
  });
}
/**
 * Mensaje del formulario de /contact.
 *
 * Va a ADMIN_EMAIL (la misma dirección que los avisos de venta, configurable
 * con EMAIL_ADMIN) en vez de a una dirección escrita a mano: en el proyecto
 * ya había cinco correos distintos repartidos por el código y no hacía falta
 * una sexta.
 *
 * El replyTo es el de quien escribió, así que responder desde la bandeja de
 * entrada le llega a esa persona sin copiar y pegar nada.
 */
export async function sendContactMessage(c: ContactMessageData): Promise<boolean> {
  return send({
    to: ADMIN_EMAIL,
    subject: `Mensaje de ${c.name} desde la web`,
    html: contactMessageEmail(c),
    replyTo: c.email,
  });
}

// ── Correos de la cuenta ─────────────────────────────────────

async function sendAccountEmail(to: string, subject: string, datos: AccountEmailData): Promise<boolean> {
  if (!resend && import.meta.env.DEV) {
    // En desarrollo no hay Resend: el enlace sale en la consola para poder seguir.
    console.log(`✉️ ${subject} → ${to}\n${datos.url}`);
    return true;
  }
  return send({ to, subject, html: accountEmail(datos), replyTo: ADMIN_EMAIL });
}

export const sendConfirmarCuenta = (to: string, url: string) =>
  sendAccountEmail(to, 'Confirma tu cuenta · Broquelizate', {
    titulo: 'Confirma tu cuenta',
    texto: ['Falta un paso para crear tu cuenta en Broquelizate: confirmar que este correo es tuyo.'],
    boton: 'Confirmar mi cuenta',
    url,
    nota: 'El enlace vence en 24 horas. Si tú no pediste esta cuenta, ignora este correo y no se creará.',
  });

export const sendCuentaExistente = (to: string, login: string, recuperar: string) =>
  sendAccountEmail(to, 'Ya tienes una cuenta · Broquelizate', {
    titulo: 'Ya tienes una cuenta',
    texto: [
      'Alguien, quizá tú, quiso crear una cuenta en Broquelizate con este correo, pero ya existe una.',
      `Si no recuerdas tu contraseña, cámbiala en ${recuperar}`,
    ],
    boton: 'Iniciar sesión',
    url: login,
    nota: 'Si no fuiste tú, no hace falta que hagas nada: tu cuenta sigue igual.',
  });

export const sendCambiarPassword = (to: string, url: string) =>
  sendAccountEmail(to, 'Cambia tu contraseña · Broquelizate', {
    titulo: 'Cambia tu contraseña',
    texto: ['Pediste cambiar la contraseña de tu cuenta en Broquelizate.'],
    boton: 'Elegir una nueva',
    url,
    nota: 'El enlace vence en una hora y sirve una sola vez. Si no lo pediste, ignora este correo: tu contraseña no cambia.',
  });

// ── Boletín ──────────────────────────────────────────────────

export const sendConfirmarBoletin = (to: string, url: string) =>
  sendAccountEmail(to, 'Confirma tu suscripción · Broquelizate', {
    titulo: 'Confirma tu suscripción',
    texto: ['Con un clic empiezas a recibir ofertas, colecciones nuevas y consejos para cuidar tus piezas.'],
    boton: 'Suscribirme',
    url,
    nota: 'Si no fuiste tú, ignora este correo y no te escribiremos.',
  });

/**
 * Agrega el correo a Contactos de Resend. Si ya estaba, lo reactiva.
 *
 * Necesita una llave con acceso completo: las de "solo envío" mandan correos pero
 * no guardan contactos. Nunca lanza.
 */
export async function guardarEnBoletin(email: string): Promise<boolean> {
  if (!resend) return false;
  try {
    const { error } = await resend.contacts.create({ email, unsubscribed: false });
    if (!error) return true;
    const reactivado = await resend.contacts.update({ email, unsubscribed: false });
    if (!reactivado.error) return true;
    console.error('❌ Resend no guardó el contacto:', error);
  } catch (e) {
    console.error('❌ Error guardando el contacto:', e);
  }
  return false;
}

/** Aviso a la tienda de que alguien confirmó su suscripción. */
export const avisarSuscripcion = (email: string, guardada: boolean) =>
  send({
    to: ADMIN_EMAIL,
    subject: guardada ? `Nueva suscripción: ${email}` : `⚠️ Agrega esta suscripción a mano: ${email}`,
    html: accountEmail({
      titulo: guardada ? 'Nueva suscripción al boletín' : 'Falta agregar una suscripción',
      texto: guardada
        ? [`${email} confirmó su suscripción y ya está en tus Contactos de Resend.`]
        : [`${email} confirmó su suscripción, pero no se pudo guardar en Resend. Agrégala a mano en Contactos.`,
           'Si pasa siempre, la llave RESEND_API_KEY es de solo envío: cámbiala por una de acceso completo.'],
      boton: 'Abrir Contactos',
      url: 'https://resend.com/contacts',
      nota: 'Desde Broadcasts, en Resend, puedes escribirles a todos a la vez.',
    }),
  });
