import { describe, expect, it } from 'vitest';
import { adminNewOrderEmail, orderConfirmationEmail, type OrderEmailData } from '@/utils/email-templates';

const venta: OrderEmailData = {
  orderId: 'id', orderNumber: 'MP-1', customerName: 'Ana', customerEmail: 'ana@ejemplo.com',
  items: [{ name: 'Anillo', quantity: 1, price: 350 }], subtotal: 350, shippingCost: 0, total: 350,
  paymentMethod: 'mercadopago', shippingAddress: {}, deliveryMethod: 'pickup',
};
const conAviso = { ...venta, avisos: ['Anillo <Dorado>: se vendió sin existencias. Faltan 1.'] };

describe('aviso de venta sin existencias', () => {
  it('le llega a la tienda, con el texto escapado', () => {
    const html = adminNewOrderEmail(conAviso);
    expect(html).toContain('Revisa el inventario antes de prepararlo');
    expect(html).toContain('Anillo &lt;Dorado&gt;: se vendió sin existencias');
  });

  it('nunca a la clienta', () => {
    expect(orderConfirmationEmail(conAviso)).not.toContain('sin existencias');
  });

  it('una venta normal no lleva aviso', () => {
    expect(adminNewOrderEmail(venta)).not.toContain('Revisa el inventario');
  });
});
