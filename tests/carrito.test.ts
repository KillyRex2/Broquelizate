import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CartItem } from '@/interfaces';
import { CartCookiesClient, CartFullError } from '@/utils/cart-cookies';
import { CART_MAX_BYTES, cartCookieSize, cartLineId, decodeCart, encodeCart } from '@/utils/cart-codec';

// Una cookie como la del navegador: si no cabe, la descarta y no avisa.
const galleta = vi.hoisted(() => ({ valor: undefined as string | undefined }));
vi.mock('js-cookie', () => ({
  default: {
    get: () => galleta.valor,
    set: (_n: string, v: string) => { if (encodeURIComponent(v).length <= 12_000 && v.length <= 4096) galleta.valor = v; },
  },
}));
vi.stubGlobal('window', { location: { protocol: 'https:' } });
beforeEach(() => { galleta.valor = undefined; });

const UUID = '7c5d90cd-02c2-45b2-87bc-53f3df10c959';
const pulsera = (nombre: string, quantity = 1): CartItem =>
  ({ productId: UUID, quantity, customizationValues: [{ fieldId: 'nombre', value: nombre }] });

/** La pulsera real más pesada: dos grupos de dijes y texto por pieza en las dos caras. */
const pulseraPesada = (n: number): CartItem => {
  const textos = Array.from({ length: 8 }, (_, i) => `Pieza ${i + 1}: Sofía Núñe${n}`).join(' | ');
  return {
    productId: UUID.slice(0, -1) + n, quantity: 1, customizationValues: [
      { fieldId: 'numero_de_piezas_corazones', value: '8' }, { fieldId: 'dijes_de_piedrita', value: '6' },
      { fieldId: 'parte_frontal', value: textos }, { fieldId: 'parte_trasera', value: textos },
    ],
  };
};

describe('formato de la cookie', () => {
  it.each<[string, CartItem]>([
    ['simple', { productId: UUID, quantity: 3 }],
    ['combinación', { productId: UUID, quantity: 1, combinationId: 'abc' }],
    ['variante', { productId: UUID, quantity: 1, variantId: 'xyz' }],
    ['texto con signos que usa el formato', pulsera(`"Ñ'andú", ~2_0 ❤️ \\ 100% | {a:[1]}`)],
  ])('se lee igual que se escribió: %s', (_n, item) => {
    expect(decodeCart(encodeCart([item]))).toEqual([item]);
  });

  it('lee los carritos guardados con el formato anterior', () => {
    const viejo = [{ productId: UUID, quantity: 2, combinationId: 'calculated', variantName: 'Dorado', variantPrice: 350,
      customizationValues: [{ fieldId: 'nombre', label: 'Nombre', type: 'text', value: 'Ana' }] }];
    expect(decodeCart(JSON.stringify(viejo))).toEqual(viejo);
    // Y al reescribirlo no se pierde con qué variante era
    expect(decodeCart(encodeCart(viejo as CartItem[]))[0]).toMatchObject({ combinationId: 'calculated', variantName: 'Dorado' });
  });

  it.each(['', '[]', '{}', '2', '2{', 'null', '2[1,2]', '[{"productId":5,"quantity":1}]', '[{"productId":"x","quantity":-1}]'])(
    'una cookie dañada es un carrito vacío: %s', raw => expect(decodeCart(raw)).toEqual([]));

  it('caben al menos cinco de las pulseras más pesadas; antes, dos', () => {
    const cinco = [1, 2, 3, 4, 5].map(pulseraPesada);
    expect(cartCookieSize(encodeCart(cinco))).toBeLessThanOrEqual(CART_MAX_BYTES);
    expect(cartCookieSize(JSON.stringify(cinco))).toBeGreaterThan(4096);
  });
});

describe('agregar al carrito', () => {
  const contenido = () => CartCookiesClient.getCart().map(i => [i.customizationValues?.[0]?.value, i.quantity]);

  it('dos personalizaciones distintas son dos renglones', () => {
    CartCookiesClient.addItem(pulsera('Ana'));
    CartCookiesClient.addItem(pulsera('Luis'));
    expect(contenido()).toEqual([['Ana', 1], ['Luis', 1]]);
  });

  it('llenar los campos en otro orden no la hace una pieza distinta', () => {
    const a = { fieldId: 'nombre', value: 'Ana' }, b = { fieldId: 'letra', value: 'Cursiva' };
    CartCookiesClient.addItem({ productId: UUID, quantity: 1, customizationValues: [a, b] });
    CartCookiesClient.addItem({ productId: UUID, quantity: 1, customizationValues: [b, a] });
    expect(CartCookiesClient.getCart()).toHaveLength(1);
    expect(CartCookiesClient.getTotalItems()).toBe(2);
  });

  it('la misma pieza suma la cantidad, sin pasar de las que hay', () => {
    CartCookiesClient.addItem({ productId: UUID, quantity: 2 }, 5);
    CartCookiesClient.addItem({ productId: UUID, quantity: 2 }, 5);
    expect(CartCookiesClient.getTotalItems()).toBe(4);
    CartCookiesClient.addItem({ productId: UUID, quantity: 2 }, 5);
    expect(CartCookiesClient.getTotalItems()).toBe(5);
  });

  it('si no cabe lo dice, y lo que ya había sigue ahí', () => {
    let agregadas = 0;
    expect(() => { for (let n = 0; n < 9; n++) { CartCookiesClient.addItem(pulseraPesada(n)); agregadas++; } }).toThrow(CartFullError);
    expect(agregadas).toBeGreaterThanOrEqual(5);
    expect(CartCookiesClient.getCart()).toHaveLength(agregadas);
  });

  it('cambiar o quitar un renglón no toca los demás del mismo producto', () => {
    ['Ana', 'Luis', 'Sofía'].forEach(n => CartCookiesClient.addItem(pulsera(n)));
    CartCookiesClient.updateItemQuantity(cartLineId(pulsera('Luis')), 3);
    CartCookiesClient.removeItem(cartLineId(pulsera('Ana')));
    expect(contenido()).toEqual([['Luis', 3], ['Sofía', 1]]);
  });
});
