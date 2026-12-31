// src/utils/ticket.ts
//
// Qué dice un ticket, sin decidir cómo se dibuja.
//
// El ticket se enseña en dos formas: en pantalla (ticket-viewer) y en PDF
// (ticketGenerator). Las dos salen de aquí, para que lo que se ve en el teléfono
// y lo que se imprime no puedan decir cosas distintas.

import type { Parte } from '@/utils/pago-dividido';

export interface Tienda {
  nombre: string;
  direccion: string;
  telefono: string;
}

/** Los datos de la tienda en las ventas de mostrador. */
export const TIENDA: Tienda = {
  nombre: 'Broquelizate',
  direccion: 'Calle Escobedo esquina con Calle Bravo (segundo piso), Colonia Centro, Gómez Palacio, Durango.',
  telefono: '+52 871 461 7696',
};

export interface MontoAgregado {
  amount: number;
  description: string;
}

export interface DatosDelTicket {
  folio: string;
  productos: { name: string; quantity: number; price: number; engraving?: { notes?: string | null } | null }[];
  total: number;
  metodoDePago: string;
  /** Con qué se pagó cada parte, si la venta se cobró con varios métodos. */
  pagos?: Parte[];
  tienda?: Tienda;
  /** Cuándo fue la venta. Sin ella se usa la hora actual. */
  fecha?: Date | string | number | null;
  descuento?: number;
  envio?: number;
  montoAgregado?: number;
  /** La lista de montos del punto de venta o, en pedidos viejos, solo una descripción. */
  detalleDelMonto?: string | MontoAgregado[];
  recibido?: number;
  cambio?: number;
  observaciones?: string;
  /** `balance` es lo que DEBE después de esta venta; en cero o menos no se imprime. */
  cliente?: { name: string; phone?: string | null; balance?: number | null } | null;
}

export interface Renglon {
  etiqueta: string;
  importe: string;
  tipo: 'normal' | 'descuento' | 'extra' | 'detalle' | 'total' | 'pago' | 'cambio';
}

export interface Ticket {
  folio: string;
  tienda: Tienda;
  cliente: { nombre: string; lineas: string[] } | null;
  resumen: string;
  productos: { cantidad: number; nombre: string; importe: string; grabado: string | null }[];
  totales: Renglon[];
  /** Repetidos al final para el taller: qué se graba y con qué nota. */
  grabados: { titulo: string; nota: string }[];
  observaciones: string;
  fecha: string;
}

export const pesos = (n: number): string =>
  `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const METODOS: Record<string, string> = { card: 'Tarjeta', paypal: 'PayPal' };
export const nombreDelMetodo = (m: string) => (/^mercadopago/i.test(m) ? 'Mercado Pago' : METODOS[m] ?? (m || 'Pago'));

/** "Aretes (par)" ya dice en qué se vende; a lo demás se le pone "(pieza)". */
const conUnidad = (nombre: string) =>
  /\((?:\d+\s*)?(?:pieza|pza|par|juego|set)[^)]*\)/i.test(nombre) ? nombre : `${nombre} (pieza)`;

const comoFecha = (fecha: DatosDelTicket['fecha']) => {
  const d = fecha == null ? new Date() : new Date(fecha);
  return (Number.isNaN(d.getTime()) ? new Date() : d).toLocaleString('es-MX', {
    day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
};

export function armarTicket(d: DatosDelTicket): Ticket {
  const piezas = d.productos.reduce((n, p) => n + p.quantity, 0);
  const subtotal = d.productos.reduce((n, p) => n + p.price * p.quantity, 0);

  const totales: Renglon[] = [{ etiqueta: 'Subtotal', importe: pesos(subtotal), tipo: 'normal' }];
  if ((d.descuento ?? 0) > 0) totales.push({ etiqueta: 'Descuento', importe: `-${pesos(d.descuento!)}`, tipo: 'descuento' });
  if ((d.envio ?? 0) > 0) totales.push({ etiqueta: 'Envío', importe: pesos(d.envio!), tipo: 'normal' });

  if ((d.montoAgregado ?? 0) > 0) {
    const montos = Array.isArray(d.detalleDelMonto) ? d.detalleDelMonto.filter(x => Number(x?.amount) > 0) : [];
    totales.push({
      etiqueta: montos.length > 1 ? 'Montos agregados' : 'Monto agregado',
      importe: pesos(d.montoAgregado!),
      tipo: 'extra',
    });
    if (montos.length > 1) {
      for (const x of montos) {
        totales.push({ etiqueta: x.description?.trim() || 'Monto agregado', importe: pesos(x.amount), tipo: 'detalle' });
      }
    } else {
      const unica = (typeof d.detalleDelMonto === 'string' ? d.detalleDelMonto : montos[0]?.description ?? '').trim();
      // Con uno solo el importe ya está arriba: aquí nada más se dice de qué es.
      if (unica) totales.push({ etiqueta: unica, importe: '', tipo: 'detalle' });
    }
  }

  totales.push(
    { etiqueta: 'Total', importe: pesos(d.total), tipo: 'total' },
    ...(d.pagos?.length ? d.pagos : [{ metodo: d.metodoDePago, monto: d.total }])
      .map((p): Renglon => ({ etiqueta: nombreDelMetodo(p.metodo), importe: pesos(p.monto), tipo: 'pago' })),
  );
  if ((d.recibido ?? 0) > 0) totales.push({ etiqueta: 'Recibido', importe: pesos(d.recibido!), tipo: 'pago' });
  if ((d.cambio ?? 0) > 0) totales.push({ etiqueta: 'Vuelto', importe: pesos(d.cambio!), tipo: 'cambio' });

  const { cliente } = d;
  return {
    folio: d.folio,
    tienda: d.tienda ?? TIENDA,
    cliente: cliente?.name
      ? {
          nombre: cliente.name,
          lineas: [
            ...((cliente.balance ?? 0) > 0 ? [`Adeudo: ${pesos(cliente.balance!)}`] : []),
            ...(cliente.phone ? [cliente.phone] : []),
          ],
        }
      : null,
    resumen: `${d.productos.length} ${d.productos.length === 1 ? 'producto' : 'productos'} · ${piezas} ${piezas === 1 ? 'pieza' : 'piezas'}`,
    productos: d.productos.map(p => ({
      cantidad: p.quantity,
      nombre: conUnidad(p.name),
      importe: pesos(p.price * p.quantity),
      grabado: p.engraving ? (p.engraving.notes ?? '').trim() : null,
    })),
    totales,
    grabados: d.productos.filter(p => p.engraving).map(p => ({
      titulo: `${p.name} (x${p.quantity})`,
      nota: (p.engraving?.notes ?? '').trim(),
    })),
    observaciones: (d.observaciones ?? '').trim(),
    fecha: comoFecha(d.fecha),
  };
}
