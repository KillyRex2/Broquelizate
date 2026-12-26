import { describe, expect, it } from 'vitest';
import { armarTicket, pesos, type DatosDelTicket } from '@/utils/ticket';

const base: DatosDelTicket = {
  folio: 'ORD-1',
  productos: [{ name: 'Cadena (pieza)', price: 320, quantity: 2 }, { name: 'Aretes (par)', price: 100, quantity: 1 }],
  total: 740,
  metodoDePago: 'Efectivo',
  fecha: '2026-12-24T18:00:00.000Z',
};
const renglones = (d: Partial<DatosDelTicket>) => armarTicket({ ...base, ...d }).totales.map(r => [r.etiqueta, r.importe]);

describe('ticket', () => {
  it('suma los productos y cuenta las piezas', () => {
    const t = armarTicket(base);
    expect(t.resumen).toBe('2 productos · 3 piezas');
    expect(t.productos.map(p => p.importe)).toEqual(['$640.00', '$100.00']);
    expect(t.totales).toEqual([
      { etiqueta: 'Subtotal', importe: '$740.00', tipo: 'normal' },
      { etiqueta: 'Total', importe: '$740.00', tipo: 'total' },
      { etiqueta: 'Efectivo', importe: '$740.00', tipo: 'pago' },
    ]);
  });

  it('no repite "(pieza)" en lo que ya dice cómo se vende', () => {
    const nombres = armarTicket({
      ...base,
      productos: ['Cadena (pieza)', 'Aretes (par)', 'Aros (2 piezas)', 'Arreglo de cadena'].map(name => ({ name, price: 1, quantity: 1 })),
    }).productos.map(p => p.nombre);
    expect(nombres).toEqual(['Cadena (pieza)', 'Aretes (par)', 'Aros (2 piezas)', 'Arreglo de cadena (pieza)']);
  });

  it('enseña descuento y envío solo cuando los hay', () => {
    expect(renglones({ descuento: 40, envio: 166.42 })).toEqual([
      ['Subtotal', '$740.00'], ['Descuento', '-$40.00'], ['Envío', '$166.42'], ['Total', '$740.00'], ['Efectivo', '$740.00'],
    ]);
    expect(renglones({ descuento: 0, envio: 0, montoAgregado: 0 })).toHaveLength(3);
  });

  it('desglosa varios montos; con uno solo dice de qué es sin repetir el importe', () => {
    expect(renglones({ montoAgregado: 130, detalleDelMonto: [{ amount: 80, description: 'Perforación' }, { amount: 50, description: '' }] }).slice(1, 4))
      .toEqual([['Montos agregados', '$130.00'], ['Perforación', '$80.00'], ['Monto agregado', '$50.00']]);
    expect(renglones({ montoAgregado: 80, detalleDelMonto: [{ amount: 80, description: 'Perforación' }] }).slice(1, 3))
      .toEqual([['Monto agregado', '$80.00'], ['Perforación', '']]);
    // Pedidos viejos: solo guardaban la descripción.
    expect(renglones({ montoAgregado: 80, detalleDelMonto: 'Perforación' })[2]).toEqual(['Perforación', '']);
  });

  it('pone recibido y vuelto', () => {
    expect(renglones({ recibido: 1000, cambio: 260 }).slice(-2)).toEqual([['Recibido', '$1,000.00'], ['Vuelto', '$260.00']]);
  });

  it('traduce el método de pago de las compras en línea', () => {
    expect(['mercadopago', 'mercadopago-pos', 'card', 'paypal', 'Débito', ''].map(m => renglones({ metodoDePago: m }).at(-1)![0]))
      .toEqual(['Mercado Pago', 'Mercado Pago', 'Tarjeta', 'PayPal', 'Débito', 'Pago']);
  });

  it('el adeudo del cliente solo sale si debe', () => {
    expect(armarTicket({ ...base, cliente: { name: 'Ana', phone: '871', balance: 500 } }).cliente)
      .toEqual({ nombre: 'Ana', lineas: ['Adeudo: $500.00', '871'] });
    expect(armarTicket({ ...base, cliente: { name: 'Ana', balance: 0 } }).cliente).toEqual({ nombre: 'Ana', lineas: [] });
    expect(armarTicket({ ...base, cliente: null }).cliente).toBeNull();
  });

  it('lleva la fecha de la venta y no la de la reimpresión', () => {
    expect(armarTicket(base).fecha).toMatch(/^24 de diciembre de 2026/);
    expect(armarTicket({ ...base, fecha: 'no es fecha' }).fecha).toContain(String(new Date().getFullYear()));
  });

  it('repite los grabados al final para el taller', () => {
    const t = armarTicket({ ...base, productos: [{ name: 'Brazalete', price: 320, quantity: 1, engraving: { notes: ' 29/01/25 ' } }, { name: 'Dije', price: 1, quantity: 1 }] });
    expect(t.productos.map(p => p.grabado)).toEqual(['29/01/25', null]);
    expect(t.grabados).toEqual([{ titulo: 'Brazalete (x1)', nota: '29/01/25' }]);
  });

  it('formatea pesos con separador de miles', () => {
    expect([pesos(1930), pesos(0), pesos(NaN), pesos(1234567.5)]).toEqual(['$1,930.00', '$0.00', '$0.00', '$1,234,567.50']);
  });
});
