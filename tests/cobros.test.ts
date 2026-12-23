import Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { db, eq, order_items, orders } from 'astro:db';
import type { CheckoutQuote } from '@/utils/checkout';
import {
  aplicarPago, cerrarIntentoAnterior, confirmarAlVolver, guardarPedidoEnEspera, limpiarDireccion, pedidoDelPago,
  resolverCobrosPendientes, type PagoConsultado,
} from '@/utils/cobros';
import { sendPurchaseEmails } from '@/utils/email';
import { esSoloIntento } from '@/utils/order-status';
import { leerOrdenPaypal, pagosPaypal } from '@/utils/paypal';
import { leerPaymentIntent, pagosStripe } from '@/utils/stripe';
import { POST as webhook } from '@/pages/api/stripe-webhook';
import { resetDb } from './support/astro-db';
import { leerPedido, producto, stock } from './support/fixtures';

vi.mock('@/utils/email', () => ({ sendPurchaseEmails: vi.fn(async () => {}), sendShippingNotification: vi.fn(async () => {}) }));
const correos = vi.mocked(sendPurchaseEmails);

const PAGADO: PagoConsultado = { estado: 'pagado', monto: 600 };
const SIN_PAGAR: PagoConsultado = { estado: 'sin-pagar', monto: 0 };
const EN_PROCESO: PagoConsultado = { estado: 'en-proceso', monto: 0 };

const compra = {
  deliveryMethod: 'pickup', subtotal: 600, itemsCount: 2, total: 600,
  items: [{
    productId: 'collar', name: 'Collar', quantity: 2, unitPrice: 300, lineTotal: 600, combinationId: null, variantId: null,
    customizationData: [{ fieldId: 'n', label: 'Nombre', type: 'text', value: 'Ana' }],
    engraving: { imageUrl: 'https://x/a.png' },
  }],
  shipping: { shippingCost: 0, carrierRate: 0, carrier: null, service: 'Recoger en tienda', deliveryDays: 1 },
} as unknown as CheckoutQuote;

/** Un pago empezado hace `minutos`, con el pedido ya guardado. */
async function empezar(metodo: 'card' | 'paypal' = 'card', minutos = 0) {
  const referencia = crypto.randomUUID();
  const paymentId = metodo === 'card' ? `pi_${referencia.slice(0, 8)}` : `PP${referencia.slice(0, 8)}`;
  const { orderId } = await guardarPedidoEnEspera({
    metodo, paymentId, referencia, checkout: compra, customerEmail: 'ana@ejemplo.com', customerName: 'Ana Ruiz',
    shippingAddress: { phone: '871' },
  });
  if (minutos) await db.update(orders).set({ createdAt: new Date(Date.now() - minutos * 60_000) } as any).where(eq(orders.id, orderId));
  return { referencia, paymentId, orderId };
}

let stripeDice: MockInstance<typeof pagosStripe.consultar>, paypalDice: MockInstance<typeof pagosPaypal.consultar>, anular: MockInstance<typeof pagosStripe.anular>;
beforeEach(async () => {
  await resetDb();
  correos.mockReset();
  for (const m of ['error', 'warn', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  stripeDice = vi.spyOn(pagosStripe, 'consultar').mockResolvedValue(SIN_PAGAR);
  paypalDice = vi.spyOn(pagosPaypal, 'consultar').mockResolvedValue(SIN_PAGAR);
  anular = vi.spyOn(pagosStripe, 'anular').mockResolvedValue();
  await producto('collar', { stock: 5 });
});

describe('el pedido existe antes de cobrar', () => {
  it('queda pendiente, completo y sin tocar el inventario', async () => {
    const { orderId, paymentId } = await empezar();
    expect(await leerPedido(orderId)).toMatchObject({ status: 'pending', paymentMethod: 'card', paymentId, total: 600, deliveryMethod: 'pickup' });
    expect((await leerPedido(orderId)).orderNumber).toMatch(/^ORD-\d{8}-/);
    expect(JSON.parse((await leerPedido(orderId)).shippingAddress)).toEqual({ phone: '871', name: 'Ana Ruiz' });
    const [renglon] = await db.select().from(order_items).where(eq(order_items.orderId, orderId));
    expect(renglon).toMatchObject({ quantity: 2, price: 300, engraving: '{"imageUrl":"https://x/a.png"}' });
    expect(renglon.customizationData).toContain('Ana');
    expect(await stock('collar')).toBe(5);
    expect(correos).not.toHaveBeenCalled();
  });

  it('la dirección no puede colar renglones del mostrador', () => {
    expect(limpiarDireccion({ city: ' Torreón ', adHocItems: [{ name: 'Anillo gratis' }], extraCharges: [1], phone: 871, name: '' }, 'Ana'))
      .toEqual({ city: 'Torreón', name: 'Ana' });
    expect(limpiarDireccion(null)).toEqual({});
  });
});

describe('confirmar el pago', () => {
  it('la página, el webhook y la revisión a la vez cuentan como una venta', async () => {
    const { orderId } = await empezar();
    stripeDice.mockResolvedValue(PAGADO);
    const pedido = await leerPedido(orderId);
    await Promise.all([confirmarAlVolver(orderId), aplicarPago(pedido, PAGADO), aplicarPago(pedido, PAGADO), confirmarAlVolver(orderId)]);
    expect((await leerPedido(orderId)).status).toBe('paid');
    expect(await stock('collar')).toBe(3);
    expect(correos).toHaveBeenCalledTimes(1);
  });

  it('un pago menor al total no confirma nada', async () => {
    const { orderId } = await empezar();
    expect(await aplicarPago(await leerPedido(orderId), { estado: 'pagado', monto: 1 })).toBe('por-revisar');
    expect((await leerPedido(orderId)).status).toBe('pending');
  });

  it('abrir la página del pedido sin haber pagado no lo confirma', async () => {
    const { orderId } = await empezar();
    expect(await confirmarAlVolver(orderId)).toBe('sin-pagar');
    expect((await leerPedido(orderId)).status).toBe('pending');
  });

  it('si Stripe no contesta, la página no truena y el pedido sigue pendiente', async () => {
    const { orderId } = await empezar();
    stripeDice.mockRejectedValue(new Error('caído'));
    expect(await confirmarAlVolver(orderId)).toBe('en-proceso');
    expect((await leerPedido(orderId)).status).toBe('pending');
  });

  it('un pedido de Mercado Pago o ya pagado no se consulta', async () => {
    const { orderId } = await empezar();
    await db.update(orders).set({ status: 'shipped' } as any).where(eq(orders.id, orderId));
    expect(await confirmarAlVolver(orderId)).toBeNull();
    expect(stripeDice).not.toHaveBeenCalled();
  });
});

describe('volver a intentar', () => {
  it('sí se había cobrado: devuelve ese pedido y no cobra otra vez', async () => {
    const { referencia, orderId } = await empezar();
    stripeDice.mockResolvedValue(PAGADO);
    expect(await cerrarIntentoAnterior(referencia, 600)).toMatchObject({ id: orderId });
    expect((await leerPedido(orderId)).status).toBe('paid');
    expect(anular).not.toHaveBeenCalled();
  });

  it('tarjeta rechazada: se anula en Stripe y no deja un pedido fantasma', async () => {
    const { referencia, orderId, paymentId } = await empezar();
    expect(await cerrarIntentoAnterior(referencia, 600)).toBeNull();
    expect(anular).toHaveBeenCalledWith(paymentId);
    expect(await leerPedido(orderId)).toBeUndefined();
    expect(await db.select().from(order_items)).toHaveLength(0);
  });

  it.each([
    ['el banco todavía no contesta', () => stripeDice.mockResolvedValue(EN_PROCESO), 409],
    ['no se pudo consultar', () => stripeDice.mockRejectedValue(new Error('caído')), 503],
    ['se pagó justo al anularlo', () => anular.mockRejectedValue(new Error('ya pagado')), 503],
  ])('%s: no se cobra de nuevo', async (_n, preparar, status) => {
    const { referencia, orderId } = await empezar();
    preparar();
    await expect(cerrarIntentoAnterior(referencia, 600)).rejects.toMatchObject({ name: 'CheckoutError', status });
    expect((await leerPedido(orderId)).status).toBe('pending');
  });

  it('otra compra con otro total no se confunde con la anterior', async () => {
    const { referencia, orderId } = await empezar();
    await db.update(orders).set({ status: 'paid' } as any).where(eq(orders.id, orderId));
    expect(await cerrarIntentoAnterior(referencia, 900)).toBeNull();
    expect((await leerPedido(orderId)).status).toBe('paid');
  });

  it.each([undefined, null, '', 'x', "' OR 1=1", 42, crypto.randomUUID()])('una referencia que no es suya no hace nada: %s', async ref => {
    const { orderId } = await empezar();
    expect(await cerrarIntentoAnterior(ref, 600)).toBeNull();
    expect((await leerPedido(orderId)).status).toBe('pending');
  });
});

describe('revisar los pendientes', () => {
  it('rescata lo pagado, cierra lo abandonado y deja lo reciente', async () => {
    const pagado = await empezar('card', 30), abandonado = await empezar('card', 180), reciente = await empezar('card', 1);
    const joven = await empezar('card', 30), enRevision = await empezar('paypal', 300);
    stripeDice.mockImplementation(async (id: string) => (id === pagado.paymentId ? PAGADO : SIN_PAGAR));
    paypalDice.mockResolvedValue(EN_PROCESO);

    expect(await resolverCobrosPendientes()).toEqual({ revisados: 4, confirmados: 1, enEspera: 2, cancelados: 1, omitidos: 0 });
    expect((await leerPedido(pagado.orderId)).status).toBe('paid');
    expect(await leerPedido(abandonado.orderId)).toMatchObject({ status: 'cancelled', paymentId: null });
    expect(anular).toHaveBeenCalledExactlyOnceWith(abandonado.paymentId);
    for (const p of [reciente, joven, enRevision]) expect((await leerPedido(p.orderId)).status).toBe('pending');
  });

  it('si el proveedor no contesta o no deja anular, no se cancela', async () => {
    const a = await empezar('paypal', 300), b = await empezar('card', 300);
    paypalDice.mockRejectedValue(new Error('caído'));
    anular.mockRejectedValue(new Error('ya pagado'));
    expect(await resolverCobrosPendientes()).toMatchObject({ omitidos: 2, cancelados: 0 });
    for (const p of [a, b]) expect((await leerPedido(p.orderId)).status).toBe('pending');
  });

  it('un PayPal cerrado ya no se puede cobrar', async () => {
    const { paymentId } = await empezar('paypal', 300);
    await resolverCobrosPendientes();
    expect(await pedidoDelPago('paypal', paymentId)).toBeNull();
  });
});

describe('webhook de Stripe', () => {
  const SECRETO = 'whsec_de_prueba';
  const stripe = new Stripe('sk_test_falso');
  const avisar = (cuerpo: object, secreto = SECRETO) => {
    const payload = JSON.stringify(cuerpo);
    return webhook({
      request: new Request('https://tienda.test/api/stripe-webhook', {
        method: 'POST', body: payload,
        headers: { 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret: secreto }) },
      }),
    } as any) as Promise<Response>;
  };
  const pago = (id: string, extra = {}) => ({
    id: 'evt', object: 'event', type: 'payment_intent.succeeded',
    data: { object: { id, object: 'payment_intent', status: 'succeeded', currency: 'mxn', amount_received: 60000, ...extra } },
  });

  beforeEach(() => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_falso');
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRETO);
  });

  it('confirma la compra aunque nadie haya vuelto a la página, y repetido no hace nada', async () => {
    const { orderId, paymentId } = await empezar();
    for (let i = 0; i < 3; i++) expect((await avisar(pago(paymentId))).status).toBe(200);
    expect((await leerPedido(orderId)).status).toBe('paid');
    expect(await stock('collar')).toBe(3);
    expect(correos).toHaveBeenCalledTimes(1);
  });

  it('sin la firma de Stripe no confirma nada', async () => {
    const { orderId, paymentId } = await empezar();
    expect((await avisar(pago(paymentId), 'whsec_otro')).status).toBe(400);
    expect((await leerPedido(orderId)).status).toBe('pending');
  });

  it('un cobro ajeno a la tienda se contesta bien, para que Stripe no insista', async () => {
    expect((await avisar(pago('pi_de_otro_lado'))).status).toBe(200);
  });

  it('sin configurar contesta error, para que Stripe reintente', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', '');
    expect((await avisar(pago('pi_x'))).status).toBe(503);
  });

  it('un pago en dólares o de menos no confirma', async () => {
    const { orderId, paymentId } = await empezar();
    await avisar(pago(paymentId, { currency: 'usd' }));
    await avisar(pago(paymentId, { amount_received: 100 }));
    expect((await leerPedido(orderId)).status).toBe('pending');
  });
});

describe('lo que contesta cada proveedor', () => {
  it.each([
    ['succeeded', 'pagado', 600], ['processing', 'en-proceso', 0], ['requires_payment_method', 'sin-pagar', 0],
    ['requires_action', 'sin-pagar', 0], ['canceled', 'sin-pagar', 0],
  ])('Stripe "%s" → %s', (status, estado, monto) => {
    expect(leerPaymentIntent({ status, currency: 'mxn', amount_received: 60000 } as any)).toEqual({ estado, monto });
  });

  const orden = (...capturas: Array<[string, string, string?]>) => ({
    purchase_units: [{ payments: { captures: capturas.map(([status, value, currency_code = 'MXN']) => ({ status, amount: { value, currency_code } })) } }],
  });
  it('PayPal: cuenta lo capturado, no lo pedido', () => {
    expect(leerOrdenPaypal(orden(['COMPLETED', '600.00']))).toEqual({ estado: 'pagado', monto: 600 });
    expect(leerOrdenPaypal(orden(['PENDING', '600.00']))).toEqual(EN_PROCESO);
    expect(leerOrdenPaypal(orden(['DECLINED', '600.00']))).toEqual(SIN_PAGAR);
    expect(leerOrdenPaypal(orden(['COMPLETED', '600.00', 'USD']))).toEqual(SIN_PAGAR);
    expect(leerOrdenPaypal({ status: 'APPROVED', purchase_units: [{}] })).toEqual(SIN_PAGAR);
    expect(leerOrdenPaypal(undefined)).toEqual(SIN_PAGAR);
  });
});

describe('lo que ve la clienta en su cuenta', () => {
  it.each([
    ['pending', 'card', 'pi', true], ['cancelled', 'paypal', null, true], ['cancelled', 'mercadopago', null, true],
    ['pending', 'mercadopago', null, false], ['cancelled', 'card', 'pi', false], ['paid', 'card', 'pi', false], ['cancelled', 'Efectivo', null, false],
  ])('%s con %s y pago %s → solo intento: %s', (status, paymentMethod, paymentId, esperado) => {
    expect(esSoloIntento({ status, paymentMethod, paymentId })).toBe(esperado);
  });
});
