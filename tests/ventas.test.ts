import { describe, expect, it } from 'vitest';
import {
  cambio, descuentoDe, gananciaDe, mesALaFecha, piezasPorVenta, porMetodo, primerDiaNecesario,
  rangosDe, resumir, sumarDias, sumarMeses, topeDelEje, totalesDe, type Renglon, type Venta,
} from '@/utils/ventas';

let n = 0;
const venta = (dia: string, total: number, paymentMethod = 'Efectivo', extra: object = {}): Venta =>
  ({ id: `v${++n}`, dia, total, paymentMethod, shippingAddress: JSON.stringify(extra) });
const renglon = (v: Venta, productId: string, quantity: number, subtotal: number): Renglon =>
  ({ orderId: v.id, productId, productName: productId, quantity, subtotal });

describe('fechas', () => {
  it('cruza meses, años y bisiestos', () => {
    expect(sumarDias('2026-12-31', 1)).toBe('2027-01-01');
    expect(sumarDias('2028-03-01', -1)).toBe('2028-02-29');
    expect(sumarMeses('2026-01-15', -1)).toBe('2025-12-15');
    expect(sumarMeses('2026-11-30', 3)).toBe('2027-02-28');
  });
});

describe('contra qué se compara', () => {
  it('el mes en curso, contra los mismos días del anterior', () => {
    expect(mesALaFecha('2026-12-05')).toEqual({
      actual: { desde: '2026-12-01', hasta: '2026-12-05' },
      anterior: { desde: '2026-11-01', hasta: '2026-11-05' },
    });
    // El 31 no existe en noviembre: hasta el último.
    expect(mesALaFecha('2026-12-31').anterior.hasta).toBe('2026-11-30');
    expect(mesALaFecha('2027-01-01').anterior).toEqual({ desde: '2026-12-01', hasta: '2026-12-01' });
  });

  it('un mes a medias que va igual no sale en rojo', () => {
    const ventas = Array.from({ length: 30 }, (_, i) => venta(sumarDias('2026-11-01', i), 100))
      .concat(Array.from({ length: 5 }, (_, i) => venta(sumarDias('2026-12-01', i), 100)));
    const { actual, anterior } = mesALaFecha('2026-12-05');
    expect(cambio(totalesDe(ventas, actual).total, totalesDe(ventas, anterior).total)).toBe(0);
  });

  it('7 y 30 días contra un tramo pegado y del mismo largo', () => {
    expect(rangosDe('7d', '2026-12-31')).toEqual({
      actual: { desde: '2026-12-25', hasta: '2026-12-31' },
      anterior: { desde: '2026-12-18', hasta: '2026-12-24' },
    });
    expect(rangosDe('30d', '2026-12-31').actual.desde).toBe('2026-12-02');
    expect(rangosDe('30d', '2026-12-31').anterior).toEqual({ desde: '2026-11-02', hasta: '2026-12-01' });
  });

  it('12 meses empiezan en día 1 y se comparan hasta la misma fecha del año pasado', () => {
    expect(rangosDe('12m', '2027-01-02')).toEqual({
      actual: { desde: '2026-02-01', hasta: '2027-01-02' },
      anterior: { desde: '2025-02-01', hasta: '2026-01-02' },
    });
    expect(primerDiaNecesario('2027-01-02')).toBe('2025-02-01');
  });

  it('sin ventas antes no inventa un porcentaje', () => {
    expect(cambio(500, 0)).toBeNull();
    expect(cambio(50, 100)).toBe(-50);
  });
});

describe('resumen de un periodo', () => {
  const hoy = '2026-12-31';

  it('pinta también los días sin ventas', () => {
    const r = resumir('7d', hoy, [venta('2026-12-25', 100), venta('2026-12-31', 300), venta('2026-12-24', 999)], [], '2026-01-01');
    expect(r.barras.map(b => b.total)).toEqual([100, 0, 0, 0, 0, 0, 300]);
    expect(r).toMatchObject({ total: 400, ventas: 2, promedio: 200, anterior: 999 });
    expect(r.mejor?.desde).toBe('2026-12-31');
  });

  it('por mes salen doce barras y el mes en curso llega hasta hoy', () => {
    const r = resumir('12m', '2026-12-10', [venta('2026-01-01', 50), venta('2026-12-10', 70)], [], '2026-01-01');
    expect(r.barras).toHaveLength(12);
    expect(r.barras[0]).toMatchObject({ desde: '2026-01-01', hasta: '2026-01-31', total: 50 });
    expect(r.barras[11]).toMatchObject({ desde: '2026-12-01', hasta: '2026-12-10', total: 70 });
  });

  it('el promedio no castiga a una tienda por los meses en que no existía', () => {
    const r = resumir('12m', hoy, [venta('2026-10-15', 300), venta('2026-12-01', 300)], [], '2026-10-15');
    expect(r.porBarra).toBe(200);
  });

  it('las barras, los métodos y el total siempre cuadran', () => {
    const ventas = [
      venta('2026-12-30', 800, 'Pago dividido', { pagos: [{ metodo: 'Efectivo', monto: 300 }, { metodo: 'Débito', monto: 500 }] }),
      venta('2026-12-31', 200, 'card'), venta('2026-12-31', 100, 'mercadopago'), venta('2026-12-31', 100, 'mercadopago-pos'),
    ];
    const r = resumir('30d', hoy, ventas, [], '2026-12-01');
    const suma = (l: { total: number }[]) => l.reduce((s, x) => s + x.total, 0);
    expect([suma(r.barras), suma(r.metodos), r.total]).toEqual([1200, 1200, 1200]);
    expect(r.metodos.map(m => m.metodo)).toEqual(['Débito', 'Efectivo', 'Tarjeta', 'Mercado Pago']);
    expect(r.metodos.at(-1)).toMatchObject({ total: 200, ventas: 2 });
    expect(r.ventas).toBe(4);
  });

  it('los más vendidos son los del periodo, por piezas', () => {
    const vieja = venta('2026-01-01', 900), a = venta('2026-12-31', 500), b = venta('2026-12-30', 100);
    const r = resumir('7d', hoy, [vieja, a, b], [renglon(vieja, 'viejo', 50, 900), renglon(a, 'aretes', 2, 500), renglon(b, 'aretes', 1, 100), renglon(b, 'cadena', 1, 80)], null);
    expect(r.productos.map(p => [p.productId, p.piezas, p.total])).toEqual([['aretes', 3, 600], ['cadena', 1, 80]]);
  });

  it('sin ninguna venta no truena', () => {
    const r = resumir('30d', hoy, [], [], null);
    expect(r).toMatchObject({ total: 0, ventas: 0, promedio: 0, cambio: null, mejor: null, porBarra: 0, metodos: [], productos: [] });
  });
});

describe('piezas por venta', () => {
  it('cuenta los productos momentáneos', () => {
    const a = venta('2026-12-01', 100), b = venta('2026-12-02', 500, 'Efectivo', { adHocItems: [{ name: 'Limpieza', price: 250, quantity: 2 }] });
    expect(piezasPorVenta([a, b], [renglon(a, 'x', 1, 100)], { desde: '2026-12-01', hasta: '2026-12-31' })).toBe(1.5);
  });
});

describe('ganancia', () => {
  const costos = new Map([['a', 60], ['sin', 0]]);
  const pedido = (total: number, subtotal: number, mas: object = {}) => ({ subtotal, total, shippingAddress: '{}', ...mas });

  it('resta el descuento', () => {
    expect(descuentoDe(pedido(170, 200))).toBe(30);
    expect(gananciaDe(pedido(170, 200), [{ productId: 'a', price: 100, quantity: 2 }], costos)).toEqual({ ganancia: 50, piezasSinCosto: 0 });
  });

  it('el envío y los cargos extra no parecen descuento ni ganancia', () => {
    const p = pedido(400, 200, { shippingCost: 150, shippingAddress: JSON.stringify({ extraCharges: [{ amount: 50, description: 'Grabado' }] }) });
    expect(descuentoDe(p)).toBe(0);
    expect(gananciaDe(p, [{ productId: 'a', price: 100, quantity: 2 }], costos).ganancia).toBe(80);
  });

  it('lo que no tiene costo se avisa, no se cuenta como ganancia pura', () => {
    const r = gananciaDe(pedido(180, 200), [{ productId: 'a', price: 100, quantity: 1 }, { productId: 'sin', price: 100, quantity: 1 }], costos);
    expect(r).toEqual({ ganancia: 30, piezasSinCosto: 1 }); // 40 menos la mitad del descuento de 20
  });
});

describe('métodos y eje', () => {
  it('si se pierde el detalle de un pago dividido, el dinero sigue ahí', () => {
    expect(porMetodo([venta('2026-12-01', 800, 'Pago dividido')])).toEqual([{ metodo: 'Pago dividido', total: 800, ventas: 1 }]);
  });

  it('el eje termina en un número redondo que cubre la barra más alta', () => {
    expect([0, 90, 790, 1110, 4000, 26500].map(topeDelEje)).toEqual([100, 100, 800, 2000, 4000, 40000]);
  });
});
