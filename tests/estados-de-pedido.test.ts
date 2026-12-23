import { describe, expect, it } from 'vitest';
import { estaSinPagar, esVenta, etiquetaDeEstado, movimientoPorEstado } from '@/utils/order-status';

describe('qué cuenta como venta', () => {
  it.each(['paid', 'processing', 'shipped', 'completed', 'delivered'])('"%s" es venta', e => expect(esVenta(e)).toBe(true));
  it.each(['pending', 'rejected', 'cancelled'])('"%s" no es venta', e => expect(esVenta(e)).toBe(false));

  it('sin pagar no es lo mismo que cancelado', () => {
    expect([estaSinPagar('pending'), estaSinPagar('rejected')]).toEqual([true, true]);
    expect([estaSinPagar('cancelled'), estaSinPagar('paid')]).toEqual([false, false]);
  });

  it('todos los estados tienen nombre en español', () => {
    for (const e of ['pending', 'rejected', 'paid', 'processing', 'shipped', 'delivered', 'completed', 'cancelled']) {
      expect(etiquetaDeEstado(e)).not.toBe(e);
    }
  });
});

describe('el inventario al cambiar el estado a mano', () => {
  it.each([
    ['paid', 'cancelled', 1, 'cancelar una venta devuelve las piezas'],
    ['paid', 'pending', 1, 'regresarla a sin pagar también'],
    ['pending', 'cancelled', 0, 'cancelar algo sin pagar no regala piezas'],
    ['cancelled', 'cancelled', 0, 'cancelar dos veces no devuelve dos veces'],
    ['pending', 'paid', -1, 'marcarlo como pagado las descuenta'],
    ['rejected', 'processing', -1, 'aunque venga de un rechazo'],
    ['cancelled', 'completed', -1, 'revivir un cancelado las vuelve a tomar'],
    ['paid', 'shipped', 0, 'avanzar una venta no mueve nada'],
  ])('%s → %s: %i (%s)', (antes, despues, esperado) => {
    expect(movimientoPorEstado(antes, despues)).toBe(esperado);
  });
});
