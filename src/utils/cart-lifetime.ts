// src/utils/cart-lifetime.ts
//
// Cuánto vive un carrito, en un solo lugar.
//
// Lo necesitan dos partes que no se ven entre sí: quien escribe la cookie
// (utils/cart-cookies, en el navegador) y quien borra de Cloudinary las
// imágenes que nunca llegaron a un pedido (en el servidor). Cada una tenía su
// número, 30 y 7 días, y con esa diferencia la limpieza podía borrar la imagen
// de una clienta que todavía la tenía en su carrito.
//
// Sin imports a propósito: este archivo se carga en los dos lados.

/** Días que dura la cookie del carrito. Se renueva cada vez que cambia. */
export const CART_COOKIE_DAYS = 30;

/**
 * Días que se conserva una imagen que no está en ningún pedido.
 *
 * El doble de la cookie, y no lo mismo, porque la cookie se renueva: quien sube
 * su imagen hoy y cambia una cantidad el día 29 conserva el carrito hasta el 59.
 */
export const CART_IMAGE_GRACE_DAYS = CART_COOKIE_DAYS * 2;
