// src/utils/cliente-del-pedido.ts
//
// A nombre de quién está un pedido. En una venta de mostrador, customerEmail es el
// correo de quien la capturó: usarlo de respaldo hacía que todas dijeran "Admin".

import { METODOS_DEL_POS } from '@/utils/pago-dividido';

interface Pedido {
  shippingAddress: string | null;
  customerEmail: string | null;
  paymentMethod: string | null;
}

/** @param registrado Nombre en la lista de clientes, si el pedido está ligado a uno. */
export function clienteDelPedido(p: Pedido, registrado?: string | null): string {
  let datos: Record<string, unknown> = {};
  try { datos = JSON.parse(p.shippingAddress || '{}') || {}; } catch { /* se sigue con lo demás */ }
  const texto = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

  return texto(datos.name) || texto(datos.pickupName) || texto(registrado)
    || (METODOS_DEL_POS.includes(p.paymentMethod ?? '') ? 'Venta de mostrador' : texto(p.customerEmail))
    || 'Sin nombre';
}
