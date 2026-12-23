import { beforeEach, describe, expect, it } from 'vitest';
import { aplicarStockDePedido, assertAvailable, descontarPedidoPagado } from '@/utils/stock';
import { resetDb } from './support/astro-db';
import { pedido, producto, productoConColores, productoConCombinaciones, stock } from './support/fixtures';

beforeEach(resetDb);

describe('assertAvailable', () => {
  it('suma los renglones de la misma pieza antes de comparar', async () => {
    await producto('collar', { stock: 4 });
    const dosDeTres = [{ productId: 'collar', quantity: 3 }, { productId: 'collar', quantity: 3 }];
    await expect(assertAvailable(dosDeTres)).rejects.toThrow('pediste 6, hay 4');
  });

  it('compara cada variante con su propia existencia', async () => {
    await productoConColores('anillo', { Dorado: { stock: 1 }, Plateado: { stock: 5 } });
    await expect(assertAvailable([{ productId: 'anillo', quantity: 2, variantId: 'anillo-Plateado' }])).resolves.toBeUndefined();
    await expect(assertAvailable([{ productId: 'anillo', quantity: 2, variantId: 'anillo-Dorado' }])).rejects.toThrow('pediste 2, hay 1');
  });
});

describe('descontar un pedido', () => {
  it('de un producto simple', async () => {
    await producto('collar', { stock: 4 });
    await pedido('p', [{ productId: 'collar', quantity: 3 }]);
    expect(await descontarPedidoPagado('p')).toEqual([]);
    expect(await stock('collar')).toBe(1);
  });

  it('de una variante suelta: baja la variante y el producto queda con la suma', async () => {
    await productoConColores('anillo', { Dorado: { stock: 3 }, Plateado: { stock: 2 } });
    await pedido('p', [{ productId: 'anillo', quantity: 2, variantDescription: 'Color: Dorado' }]);
    await descontarPedidoPagado('p');
    expect(await stock('anillo-Dorado')).toBe(1);
    expect(await stock('anillo-Plateado')).toBe(2);
    expect(await stock('anillo')).toBe(3);
  });

  it('de una combinación: baja la combinación y el producto queda con la suma', async () => {
    await productoConCombinaciones('dije', { 'Chica - Dorado': { price: 420, stock: 4 }, 'Grande - Dorado': { price: 450, stock: 1 } });
    await pedido('p', [{ productId: 'dije', quantity: 1, variantCombinationId: 'dije-Chica - Dorado' }]);
    await descontarPedidoPagado('p');
    expect(await stock('dije-Chica - Dorado')).toBe(3);
    expect(await stock('dije')).toBe(4);
  });

  it('sin piezas: descuenta igual, queda en negativo y lo avisa', async () => {
    await productoConColores('anillo', { Dorado: { stock: 1 } });
    await pedido('p', [{ productId: 'anillo', quantity: 3, variantDescription: 'Color: Dorado' }]);
    expect(await descontarPedidoPagado('p')).toEqual(['anillo (Color: Dorado): se vendió sin existencias. Faltan 2.']);
    expect(await stock('anillo-Dorado')).toBe(-2);
  });

  it('si la variante se renombró no inventa: no descuenta y pide ajustarlo', async () => {
    await productoConColores('anillo', { Dorado: { stock: 3 } });
    await pedido('p', [{ productId: 'anillo', variantDescription: 'Color: Rosa' }]);
    const [aviso] = await descontarPedidoPagado('p');
    expect(aviso).toContain('esa variante ya no existe o se renombró');
    expect(await stock('anillo')).toBe(3);
  });

  it('cancelar devuelve exactamente lo que se descontó', async () => {
    await productoConColores('anillo', { Dorado: { stock: 3 }, Plateado: { stock: 2 } });
    await pedido('p', [{ productId: 'anillo', quantity: 2, variantDescription: 'Color: Dorado' }]);
    await aplicarStockDePedido('p', -1);
    await aplicarStockDePedido('p', 1);
    expect(await stock('anillo-Dorado')).toBe(3);
    expect(await stock('anillo')).toBe(5);
  });
});
