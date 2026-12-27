import { describe, expect, it } from 'vitest';
import { cubrenElTotal, limpiarPartes, metodoDe, parteACredito, partesDelPedido, repartir } from '@/utils/pago-dividido';
import { armarTicket } from '@/utils/ticket';

const p = (metodo: string, monto: number) => ({ metodo, monto });

describe('repartir un pago', () => {
  it('dice cuánto falta mientras no se completa', () => {
    expect(repartir([], 800)).toEqual({ partes: [], falta: 800, feria: 0, sobra: 0 });
    expect(repartir([p('Efectivo', 300)], 800)).toMatchObject({ falta: 500, feria: 0, sobra: 0 });
  });

  it('queda completo cuando las partes suman el total', () => {
    expect(repartir([p('Efectivo', 300), p('Crédito', 500)], 800))
      .toEqual({ partes: [p('Efectivo', 300), p('Crédito', 500)], falta: 0, feria: 0, sobra: 0 });
  });

  it('el efectivo de más es feria, y no cuenta como cobrado', () => {
    const r = repartir([p('Efectivo', 500), p('Débito', 500)], 800);
    expect(r).toEqual({ partes: [p('Efectivo', 300), p('Débito', 500)], falta: 0, feria: 200, sobra: 0 });
    expect(cubrenElTotal(r.partes, 800)).toBe(true);
  });

  it('lo que se pasa con tarjeta no se puede devolver como feria', () => {
    expect(repartir([p('Débito', 500), p('Crédito', 400)], 800)).toMatchObject({ feria: 0, sobra: 100 });
    expect(repartir([p('Efectivo', 50), p('Crédito', 900)], 800)).toMatchObject({ feria: 50, sobra: 100 });
  });

  it('no se equivoca con los centavos', () => {
    expect(repartir([p('Efectivo', 0.1), p('Débito', 0.2)], 0.3)).toMatchObject({ falta: 0, feria: 0, sobra: 0 });
    // Un descuento por porcentaje deja totales con más de dos decimales.
    expect(repartir([p('Efectivo', 33.33), p('Crédito', 33.34)], 66.6667)).toMatchObject({ falta: 0, sobra: 0 });
  });
});

describe('lo que llega del navegador', () => {
  it('ignora montos vacíos, negativos y métodos que no existen', () => {
    expect(limpiarPartes([p('Efectivo', 0), p('Débito', -50), p('Regalo', 100), p('Crédito', 80), null])).toEqual([p('Crédito', 80)]);
    expect(limpiarPartes('x')).toEqual([]);
  });

  it('junta dos tarjetas del mismo tipo', () => {
    expect(limpiarPartes([p('Crédito', 200), p('Crédito', 300)])).toEqual([p('Crédito', 500)]);
  });

  it('con un solo método es una venta normal', () => {
    expect(metodoDe([p('Débito', 800)])).toBe('Débito');
    expect(metodoDe([p('Débito', 400), p('Efectivo', 400)])).toBe('Pago dividido');
  });

  it('a la cuenta de la clienta solo va la parte a crédito', () => {
    expect(parteACredito([p('Efectivo', 200), p('Venta a crédito', 600)])).toBe(600);
    expect(parteACredito([p('Efectivo', 200), p('Crédito', 600)])).toBe(0);
  });
});

describe('leer un pedido guardado', () => {
  const partes = [p('Efectivo', 300), p('Crédito', 500)];

  it('separa el dividido y deja igual a los demás', () => {
    expect(partesDelPedido({ paymentMethod: 'Pago dividido', total: 800, shippingAddress: JSON.stringify({ pagos: partes }) })).toEqual(partes);
    expect(partesDelPedido({ paymentMethod: 'Débito', total: 800, shippingAddress: '{}' })).toEqual([p('Débito', 800)]);
  });

  it('si el detalle se perdió, el dinero no desaparece del reporte', () => {
    for (const shippingAddress of ['{}', 'roto', null]) {
      expect(partesDelPedido({ paymentMethod: 'Pago dividido', total: 800, shippingAddress })).toEqual([p('Pago dividido', 800)]);
    }
  });

  it('el ticket enseña cada parte', () => {
    const t = armarTicket({ folio: '1', productos: [{ name: 'Cadena', price: 800, quantity: 1 }], total: 800, metodoDePago: 'Pago dividido', pagos: partes, recibido: 500, cambio: 200 });
    expect(t.totales.filter(r => r.tipo !== 'normal').map(r => [r.etiqueta, r.importe])).toEqual([
      ['Total', '$800.00'], ['Efectivo', '$300.00'], ['Crédito', '$500.00'], ['Recibido', '$500.00'], ['Vuelto', '$200.00'],
    ]);
  });
});
