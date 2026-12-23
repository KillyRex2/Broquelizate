import { beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmOrderByReference, failOrderByReference } from '@/utils/mercadopago-orders';
import { sendPurchaseEmails } from '@/utils/email';
import { resetDb } from './support/astro-db';
import { leerPedido, pedido, producto, stock } from './support/fixtures';

vi.mock('@/utils/email', () => ({ sendPurchaseEmails: vi.fn(async () => {}), sendShippingNotification: vi.fn(async () => {}) }));
const correos = vi.mocked(sendPurchaseEmails);

beforeEach(async () => {
  await resetDb();
  correos.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await producto('collar', { stock: 5 });
});

describe('confirmar un pago de Mercado Pago', () => {
  it('marca pagado, descuenta y avisa', async () => {
    await pedido('ref', [{ productId: 'collar', quantity: 2 }]);
    expect(await confirmOrderByReference('ref', 777)).toMatchObject({ ok: true, alreadyPaid: false });
    expect(await leerPedido('ref')).toMatchObject({ status: 'paid', paymentId: '777' });
    expect(await stock('collar')).toBe(3);
    expect(correos).toHaveBeenCalledTimes(1);
  });

  it('dos avisos al mismo tiempo cuentan como uno', async () => {
    await pedido('ref', [{ productId: 'collar' }]);
    await Promise.all([1, 2, 3].map(() => confirmOrderByReference('ref', 777)));
    expect(await stock('collar')).toBe(4);
    expect(correos).toHaveBeenCalledTimes(1);
  });

  it.each(['paid', 'processing', 'shipped', 'completed'])('un aviso repetido no toca un pedido en "%s"', async status => {
    await pedido('ref', [{ productId: 'collar' }], { status });
    expect(await confirmOrderByReference('ref', 777)).toMatchObject({ ok: true, alreadyPaid: true });
    expect((await leerPedido('ref')).status).toBe(status);
    expect(await stock('collar')).toBe(5);
    expect(correos).not.toHaveBeenCalled();
  });

  it('se agotó antes de pagarse: el pedido se registra y la tienda se entera', async () => {
    await producto('ultima', { stock: 0 });
    await pedido('oxxo', [{ productId: 'ultima' }]);
    expect(await confirmOrderByReference('oxxo', 777)).toMatchObject({ ok: true });
    expect((await leerPedido('oxxo')).status).toBe('paid');
    expect(correos).toHaveBeenCalledTimes(1);
    expect(correos.mock.calls[0]![0].avisos).toEqual(['ultima: se vendió sin existencias. Faltan 1.']);
  });

  it('una tarjeta rechazada y después otra aprobada es una venta', async () => {
    await pedido('ref', [{ productId: 'collar' }]);
    await failOrderByReference('ref', 'rejected');
    expect((await leerPedido('ref')).status).toBe('rejected');
    expect(await confirmOrderByReference('ref', 778)).toMatchObject({ ok: true, alreadyPaid: false });
    expect(await leerPedido('ref')).toMatchObject({ status: 'paid', paymentId: '778' });
    expect(correos).toHaveBeenCalledTimes(1);
  });

  it('un cobro cancelado no revive solo, pero deja el rastro del pago', async () => {
    await pedido('ref', [{ productId: 'collar' }], { status: 'cancelled' });
    expect(await confirmOrderByReference('ref', 777)).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(await leerPedido('ref')).toMatchObject({ status: 'cancelled', paymentId: '777' });
    expect(await stock('collar')).toBe(5);
    expect(correos).not.toHaveBeenCalled();
  });

  it('una venta de mostrador no manda correos', async () => {
    await pedido('pos', [{ productId: 'collar' }], { paymentMethod: 'mercadopago-pos' });
    await confirmOrderByReference('pos', 777);
    expect(await stock('collar')).toBe(4);
    expect(correos).not.toHaveBeenCalled();
  });

  it('una referencia que no existe no hace nada', async () => {
    expect(await confirmOrderByReference('nada')).toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('un pago que no se completó', () => {
  it.each(['paid', 'processing', 'shipped', 'completed'])('no cancela un pedido en "%s"', async status => {
    await pedido('ref', [{ productId: 'collar' }], { status });
    await failOrderByReference('ref', 'cancelled');
    expect((await leerPedido('ref')).status).toBe(status);
  });
});
