// src/utils/pago-dividido.ts
//
// Una venta de mostrador cobrada con varios métodos: una parte en efectivo, otra
// con tarjeta, otra a la cuenta de la clienta.
//
// El pedido se guarda con el método PAGO_DIVIDIDO y las partes van en
// shippingAddress.pagos, junto a los montos adicionales y los productos
// momentáneos, que ya viven ahí por lo mismo: así no hace falta migrar la base.
//
// Se usa en el servidor y en el navegador: sin imports de Astro.

export const PAGO_DIVIDIDO = 'Pago dividido';
export const EFECTIVO = 'Efectivo';
export const VENTA_A_CREDITO = 'Venta a crédito';

/** Con qué se cobra en el mostrador, en el orden en que se enseñan. */
export const METODOS_DE_MOSTRADOR = [EFECTIVO, 'Débito', 'Crédito', VENTA_A_CREDITO];

export interface Parte {
  metodo: string;
  monto: number;
}

// Las cuentas van en centavos: en pesos, 0.1 + 0.2 no da 0.3 y un pago exacto
// saldría como si le faltara.
const centavos = (n: unknown) => Math.round((Number(n) || 0) * 100);
const suma = (partes: Parte[]) => partes.reduce((s, p) => s + centavos(p.monto), 0);

/** Tira lo vacío y lo que no es un método de mostrador, y junta los repetidos. */
export function limpiarPartes(partes: unknown): Parte[] {
  const lista = Array.isArray(partes) ? partes : [];
  return METODOS_DE_MOSTRADOR
    .map(metodo => ({
      metodo,
      monto: lista.reduce((s, p) => s + (p?.metodo === metodo ? Math.max(0, centavos(p.monto)) : 0), 0) / 100,
    }))
    .filter(p => p.monto > 0);
}

export interface Reparto {
  /** Lo que se cobró con cada método, ya sin la feria. */
  partes: Parte[];
  falta: number;
  feria: number;
  /** Lo que se pasa y no se puede devolver, porque no es efectivo. */
  sobra: number;
}

/**
 * Cómo va el cobro con lo capturado hasta ahora. El efectivo se captura como se
 * recibe: si con él se pasa del total, lo que sobra es la feria.
 */
export function repartir(capturado: Parte[], total: number): Reparto {
  const partes = limpiarPartes(capturado);
  const diferencia = suma(partes) - centavos(total);
  const efectivo = centavos(partes.find(p => p.metodo === EFECTIVO)?.monto);
  const feria = Math.max(0, Math.min(diferencia, efectivo));
  return {
    partes: limpiarPartes([...partes.filter(p => p.metodo !== EFECTIVO), { metodo: EFECTIVO, monto: (efectivo - feria) / 100 }]),
    falta: Math.max(0, -diferencia) / 100,
    feria: feria / 100,
    sobra: Math.max(0, diferencia - feria) / 100,
  };
}

export const cubrenElTotal = (partes: Parte[], total: number): boolean => suma(partes) === centavos(total);

/** Dividido solo si de verdad se usó más de un método. */
export const metodoDe = (partes: Parte[]): string => (partes.length === 1 ? partes[0].metodo : PAGO_DIVIDIDO);

/** Lo que se le carga a la cuenta de la clienta. */
export const parteACredito = (partes: Parte[]): number => partes.find(p => p.metodo === VENTA_A_CREDITO)?.monto ?? 0;

/**
 * Con qué se pagó un pedido ya guardado. Los que se cobraron con un solo método
 * dan una sola parte, así los reportes tratan a todos por igual.
 */
export function partesDelPedido(p: { paymentMethod: string | null; total: number | null; shippingAddress?: string | null }): Parte[] {
  if (p.paymentMethod === PAGO_DIVIDIDO) {
    try {
      const partes = limpiarPartes(JSON.parse(p.shippingAddress || '{}')?.pagos);
      if (partes.length) return partes;
    } catch { /* sin detalle se cuenta completo, abajo */ }
  }
  return [{ metodo: p.paymentMethod || 'Desconocido', monto: p.total ?? 0 }];
}

/** Todo lo que se cobra desde el punto de venta, no en la tienda en línea. */
export const METODOS_DEL_POS = [...METODOS_DE_MOSTRADOR, PAGO_DIVIDIDO, 'mercadopago-pos'];
