// Esto borra archivos que no se pueden recuperar: cada regla tiene su prueba.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { v2 as cloudinary } from 'cloudinary';
import { db, eq, order_items } from 'astro:db';
import { limpiar } from '@/utils/limpieza-cloudinary';
import { CART_COOKIE_DAYS, CART_IMAGE_GRACE_DAYS } from '@/utils/cart-lifetime';
import { CARPETA_PERSONALIZACION as CARPETA } from '@/utils/subida-publica';
import { resetDb } from './support/astro-db';
import { pedido, producto } from './support/fixtures';

vi.mock('cloudinary', () => ({ v2: { config: vi.fn(), api: { resources: vi.fn(), delete_resources: vi.fn() } } }));
const api = vi.mocked(cloudinary.api);

const url = (nombre: string) => `https://res.cloudinary.com/x/image/upload/c_fill,w_200/v1/${CARPETA}/${nombre}.jpg`;
const imagen = (nombre: string, dias: number, bytes = 1000) => ({
  public_id: nombre.includes('/') ? nombre : `${CARPETA}/${nombre}`,
  created_at: new Date(Date.now() - dias * 86_400_000).toISOString(), bytes,
});
const borradas = () => api.delete_resources.mock.calls.flatMap(([ids]) => ids as string[]);

beforeEach(async () => {
  await resetDb();
  api.delete_resources.mockReset().mockImplementation(async (ids: any) => ({ deleted: Object.fromEntries(ids.map((i: string) => [i, 'deleted'])) }) as any);
});

const enCloudinary = (...resources: object[]) => api.resources.mockReset().mockResolvedValue({ resources } as any);

describe('limpieza de imágenes de clientas', () => {
  it('conserva las de un pedido, estén en customizationData o solo en engraving', async () => {
    await producto('pulsera');
    await pedido('a', [{ productId: 'pulsera' }]);
    await pedido('b', [{ productId: 'pulsera' }]);
    await db.update(order_items).set({ customizationData: JSON.stringify([{ type: 'image', value: url('foto') }]) } as any).where(eq(order_items.orderId, 'a'));
    await db.update(order_items).set({ engraving: JSON.stringify({ imageUrl: url('grabado') }) } as any).where(eq(order_items.orderId, 'b'));
    enCloudinary(imagen('foto', 400), imagen('grabado', 400), imagen('abandonada', 400));

    expect(await limpiar('borrar')).toMatchObject({ enUso: 2, borradas: 1 });
    expect(borradas()).toEqual([`${CARPETA}/abandonada`]);
  });

  it('conserva las que todavía pueden estar en un carrito', async () => {
    enCloudinary(imagen('hoy', 0), imagen('del-mes', CART_COOKIE_DAYS + 1), imagen('en-el-limite', CART_IMAGE_GRACE_DAYS - 1));
    expect(await limpiar('borrar')).toMatchObject({ muyNuevas: 3, borradas: 0 });
    expect(api.delete_resources).not.toHaveBeenCalled();
  });

  it('nunca toca una foto de producto, aunque aparezca en la lista', async () => {
    enCloudinary(imagen('catalogo/anillo', 900), imagen(`${CARPETA}-otra/x`, 900));
    await limpiar('borrar');
    expect(api.delete_resources).not.toHaveBeenCalled();
  });

  it('el reporte no borra nada', async () => {
    enCloudinary(imagen('abandonada', 400, 5000));
    expect(await limpiar()).toMatchObject({ huerfanas: 1, bytesHuerfanas: 5000, borradas: 0, bytesLiberados: 0 });
    expect(api.delete_resources).not.toHaveBeenCalled();
  });

  it('cuenta solo lo que Cloudinary confirmó', async () => {
    enCloudinary(imagen('si', 400, 3000), imagen('no', 400, 9000));
    api.delete_resources.mockResolvedValue({ deleted: { [`${CARPETA}/si`]: 'deleted', [`${CARPETA}/no`]: 'not_found' } } as any);
    expect(await limpiar('borrar')).toMatchObject({ borradas: 1, bytesLiberados: 3000 });
  });
});
