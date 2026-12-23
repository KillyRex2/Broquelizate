import { beforeEach, describe, expect, it } from 'vitest';
import { priceItems } from '@/utils/mercadopago-orders';
import { priceCheckout } from '@/utils/checkout';
import { resetDb } from './support/astro-db';
import { producto, productoConColores, productoConCombinaciones } from './support/fixtures';

beforeEach(resetDb);

const enTienda = { exigirVariante: true };

describe('precio de un producto con un solo grupo de variantes', () => {
  beforeEach(() => productoConColores('anillo', {
    Dorado: { ajuste: 50, stock: 3 },
    Plateado: { ajuste: 0, stock: 2 },
    Negro: { ajuste: 20, stock: 1, isActive: false },
  }));

  it('suma el ajuste de la variante elegida', async () => {
    const [r] = await priceItems([{ productId: 'anillo', quantity: 2, variantId: 'anillo-Dorado' }], enTienda);
    expect(r).toMatchObject({ unitPrice: 350, lineTotal: 700, variantId: 'anillo-Dorado', combinationId: null });
  });

  it('describe la variante con lo que dice la base, no con lo que manda el navegador', async () => {
    const [r] = await priceItems([{ productId: 'anillo', quantity: 1, variantId: 'anillo-Dorado', variantCombination: 'Platino' }]);
    expect(r!.variantCombination).toBe('Color: Dorado');
  });

  it.each(['Dorado', 'Color: Dorado'])('cobra bien los carritos viejos, guardados como "calculated" (%s)', async texto => {
    const [r] = await priceItems([{ productId: 'anillo', quantity: 1, combinationId: 'calculated', variantCombination: texto }], enTienda);
    expect(r).toMatchObject({ unitPrice: 350, variantId: 'anillo-Dorado', combinationId: null });
  });

  it.each([
    ['sin elegir', {}],
    ['una que no existe', { variantId: 'inventada' }],
    ['una desactivada', { variantId: 'anillo-Negro' }],
  ])('antes de cobrar rechaza %s', async (_caso, seleccion) => {
    await expect(priceItems([{ productId: 'anillo', quantity: 1, ...seleccion }], enTienda)).rejects.toThrow('ya no está disponible');
  });

  it('al registrar un pedido ya pagado no lo rechaza', async () => {
    const [r] = await priceItems([{ productId: 'anillo', quantity: 1, variantId: 'inventada' }]);
    expect(r!.unitPrice).toBe(300);
  });
});

describe('precio de un producto con combinaciones', () => {
  it('usa el precio propio de la combinación', async () => {
    await productoConCombinaciones('dije', { 'Chica - Dorado': { price: 420, stock: 2 } });
    const [r] = await priceItems([{ productId: 'dije', quantity: 1, combinationId: 'dije-Chica - Dorado' }], enTienda);
    expect(r).toMatchObject({ unitPrice: 420, combinationId: 'dije-Chica - Dorado', variantId: null });
  });

  it('no acepta la combinación de otro producto más barato', async () => {
    await productoConCombinaciones('anillo-oro', { 'Chica - Dorado': { price: 5000, stock: 1 } });
    await productoConCombinaciones('broquel', { 'Chica - Dorado': { price: 50, stock: 9 } });
    const trampa = [{ productId: 'anillo-oro', quantity: 1, combinationId: 'broquel-Chica - Dorado' }];
    await expect(priceItems(trampa, enTienda)).rejects.toThrow('ya no está disponible');
  });

  it('si nunca se generaron las combinaciones, se sigue vendiendo como hasta ahora', async () => {
    await productoConCombinaciones('viejo', {}, { stock: 4 });
    const [r] = await priceItems([{ productId: 'viejo', quantity: 1 }], enTienda);
    expect(r!.unitPrice).toBe(300);
  });
});

describe('reglas generales', () => {
  it('ignora el precio que manda el navegador', async () => {
    await producto('collar', { price: 900 });
    const [r] = await priceItems([{ productId: 'collar', quantity: 1, price: 1, unitPrice: 1 } as any]);
    expect(r!.unitPrice).toBe(900);
  });

  it('rechaza un producto borrado', async () => {
    await producto('retirado', { isDeleted: true });
    await expect(priceItems([{ productId: 'retirado', quantity: 1 }])).rejects.toThrow('no disponible');
  });

  it('cobra las piezas extra de cada grupo, encima de la variante', async () => {
    const campos = [
      { id: 'corazones', type: 'pieces', label: 'Corazones', required: true, minPieces: 1, maxPieces: 8, pricePerPiece: 30, order: 0 },
      { id: 'piedritas', type: 'pieces', label: 'Piedritas', required: true, minPieces: 2, maxPieces: 6, pricePerPiece: 45, order: 1 },
    ];
    await productoConColores('pulsera', { Dorado: { ajuste: 50, stock: 5 } }, { customizationFields: JSON.stringify(campos) });
    const elegido = [{ fieldId: 'corazones', value: '5' }, { fieldId: 'piedritas', value: '4' }];
    const [r] = await priceItems([{ productId: 'pulsera', quantity: 1, variantId: 'pulsera-Dorado', customizationData: elegido }]);
    expect(r!.unitPrice).toBe(300 + 50 + 4 * 30 + 2 * 45);
  });
});

describe('total del checkout', () => {
  it('es el mismo que ve la clienta en la ficha', async () => {
    await productoConColores('anillo', { Dorado: { ajuste: 50, stock: 3 } });
    const c = await priceCheckout({ products: [{ productId: 'anillo', quantity: 1, variantId: 'anillo-Dorado' }], deliveryMethod: 'pickup', checkStock: true });
    expect(c.total).toBe(350);
  });

  it('no deja pagar una variante agotada aunque otras tengan', async () => {
    await productoConColores('anillo', { Dorado: { stock: 0 }, Plateado: { stock: 8 } });
    const compra = { products: [{ productId: 'anillo', quantity: 1, variantId: 'anillo-Dorado' }], deliveryMethod: 'pickup', checkStock: true };
    await expect(priceCheckout(compra)).rejects.toThrow('Sin existencias suficientes: anillo (Color: Dorado)');
  });
});
