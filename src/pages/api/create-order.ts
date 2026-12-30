// src/pages/api/create-order.ts
//
// Registra una venta de MOSTRADOR. Solo admin.
//
// Precios desde la base, descuento y cargos del admin, sin envío. El stock, el
// saldo a crédito y la orden se guardan aquí, en una sola transacción. Lleva
// llave de idempotencia para que un doble clic no registre la venta dos veces.
//
// Las compras de la tienda en línea ya no pasan por aquí: su pedido se guarda
// antes de cobrar y el pago solo lo confirma (ver utils/cobros).
import { db, orders, order_items, Product, ProductVariantCombination, ProductVariant, eq, inArray, sql } from 'astro:db';
import { v4 as uuidv4 } from 'uuid';
import type { APIRoute } from 'astro';
import { getSession } from 'auth-astro/server';
import { AMOUNT_TOLERANCE } from '@/utils/checkout';
import { describeSchemaError } from '@/utils/db-errors';
import { normalizeAdHoc, adHocTotal, type PosAdHocItem } from '@/utils/pos-adhoc';
import { PAGO_DIVIDIDO, VENTA_A_CREDITO, cubrenElTotal, limpiarPartes, metodoDe, parteACredito } from '@/utils/pago-dividido';

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

export const POST: APIRoute = async ({ request, locals }) => {
  try {
    if (!(locals as any)?.isAdmin) {
      return json({ error: 'Tu sesión terminó. Vuelve a entrar para registrar la venta.' }, 403);
    }
    return await handlePosOrder(await request.json(), await getSession(request));
  } catch (error: any) {
    // El esquema va por delante de la base: falta correr una migración. Se
    // dice con todas sus letras en vez de devolver un 500 mudo, porque quien
    // lo ve está cobrando y no puede abrir los logs del servidor.
    const faltaColumna = describeSchemaError(error);
    if (faltaColumna) {
      console.error('❌ Esquema desincronizado con la base:', error);
      return json({ error: faltaColumna }, 503);
    }

    console.error('❌ Error al crear la orden:', error);

    // Con el detalle: solo lo ve un admin, y sin esto un fallo del mostrador se
    // convierte en una tarde de adivinanzas.
    const detalle = error?.message ? String(error.message).slice(0, 300) : null;
    return json({
      error: 'Error al crear la orden',
      ...(detalle ? { details: detalle } : {}),
    }, 500);
  }
};

// ============================================================
// La venta
// ============================================================

async function handlePosOrder(data: any, session: any) {
  // Productos momentáneos: se leen ANTES de validar el carrito, porque una
  // venta puede consistir solo en ellos —un arreglo, una pieza de encargo—
  // sin un solo producto del catálogo. Esa era justo la razón por la que no
  // se podía cobrar algo que no estuviera dado de alta.
  const adHocItems: PosAdHocItem[] = normalizeAdHoc(data.adHocItems);

  const catalogo = Array.isArray(data.products) ? data.products : [];
  if (catalogo.length === 0 && adHocItems.length === 0) {
    return json({ error: 'La venta no tiene productos' }, 400);
  }
  if (catalogo.length > 50) {
    return json({ error: 'Demasiados productos en la orden' }, 400);
  }
  data.products = catalogo;

  // Email: priorizar sesión autenticada (igual que antes)
  const customerEmail = session?.user?.email || data.customerEmail;
  if (!customerEmail) return json({ error: 'Email del cliente es requerido' }, 400);

  // ── Idempotencia ──
  // El POS genera una llave por intento de venta y la manda en cada envío.
  // Si la misma llave llega dos veces (doble clic, reintento por conexión
  // lenta, pestaña duplicada), la segunda devuelve la orden que ya existe en
  // vez de registrar la venta otra vez. El candado del botón en el navegador
  // tapa el caso normal; esto tapa el resto.
  //
  // Se guarda en externalReference, que ya existe y ya está indexado. Mercado
  // Pago usa esa misma columna con su propio formato, así que no se pisan.
  const idempotencyKey = typeof data.idempotencyKey === 'string' && data.idempotencyKey.length >= 8
    ? data.idempotencyKey.slice(0, 64)
    : null;

  // ✅ RECALCULAR TOTAL SERVER-SIDE — no confiar en el cliente
  const productIds: string[] = Array.from(new Set(data.products.map((p: any) => String(p.id)).filter((id: string) => id && id !== 'undefined'))) as string[];
  if (productIds.length === 0 && adHocItems.length === 0) {
    return json({ error: 'No se encontraron productos válidos' }, 400);
  }

  // El carrito manda `variantId`, que en productos de 2+ grupos es en realidad
  // el id de una COMBINACIÓN, y en productos de 1 grupo es el id de una VARIANTE.
  const variantOrComboIds: string[] = Array.from(new Set(
    data.products
      .map((p: any) => p.combinationId || p.variantId)
      .filter((id: any) => id && id !== 'undefined' && id !== 'null')
      .map((id: any) => String(id))
  ));

  // Las cuatro lecturas van juntas: no dependen una de otra y así se paga
  // una sola ida al servidor de base de datos en vez de cuatro seguidas.
  const [existingOrder, dbProducts, dbCombinations, dbVariants] = await Promise.all([
    // ¿Esta misma venta ya se registró? (ver la nota de idempotencia arriba)
    idempotencyKey
      ? db
          .select({ id: orders.id, orderNumber: orders.orderNumber, total: orders.total, clientId: orders.clientId })
          .from(orders)
          .where(eq(orders.externalReference, idempotencyKey))
          .limit(1)
      : Promise.resolve([] as Array<{ id: string; orderNumber: string; total: number; clientId: number | null }>),

    // Con la lista vacía no se consulta: un inArray sin valores es, según el
    // driver, un error o un "todos", y aquí ya es un caso normal (venta de
    // puros productos momentáneos).
    productIds.length > 0
      ? db
          .select({ id: Product.id, price: Product.price, name: Product.name })
          .from(Product)
          .where(inArray(Product.id, productIds))
      : Promise.resolve([] as Array<{ id: string; price: number; name: string }>),

    variantOrComboIds.length > 0
      ? db
          .select({ id: ProductVariantCombination.id, price: ProductVariantCombination.price, productId: ProductVariantCombination.productId })
          .from(ProductVariantCombination)
          .where(inArray(ProductVariantCombination.id, variantOrComboIds))
      : Promise.resolve([] as Array<{ id: string; price: number; productId: string }>),

    variantOrComboIds.length > 0
      ? db
          .select({ id: ProductVariant.id, priceAdjustment: ProductVariant.priceAdjustment, productId: ProductVariant.productId })
          .from(ProductVariant)
          .where(inArray(ProductVariant.id, variantOrComboIds))
      : Promise.resolve([] as Array<{ id: string; priceAdjustment: number | null; productId: string }>),
  ]);

  // Llegó dos veces: se devuelve la venta que ya existe, sin crear otra ni
  // volver a descontar stock.
  if (existingOrder.length > 0) {
    const ya = existingOrder[0];
    console.warn('⚠️ Venta POS repetida, se devuelve la original:', ya.orderNumber);
    return json({
      id: ya.id,
      orderNumber: ya.orderNumber,
      customerEmail,
      clientId: ya.clientId,
      total: ya.total,
      duplicate: true,
      message: 'Esta venta ya estaba registrada',
    });
  }

  const dbProductMap = new Map(dbProducts.map(p => [p.id, p]));
  const dbCombinationMap = new Map(dbCombinations.map(c => [c.id, { price: c.price, productId: c.productId }]));
  const dbVariantMap = new Map(dbVariants.map(v => [v.id, { priceAdjustment: v.priceAdjustment ?? 0, productId: v.productId }]));

  let serverSubtotal = 0;
  const validatedItems: Array<{ id: string; name: string; price: number; quantity: number; variantCombinationId?: string | null; variantDescription?: string | null; engraving?: string | null }> = [];

  // Dónde hay que descontar el stock de cada renglón. Se arma aquí, con los
  // mapas que ya se leyeron: antes esto lo resolvía /api/update-stock con un
  // SELECT extra por producto.
  type DescuentoStock = { kind: 'combo' | 'variant' | 'product'; id: string; productId: string; quantity: number };
  const descuentos: DescuentoStock[] = [];

  for (const item of data.products) {
    const quantity = Math.max(1, Math.min(99, Math.floor(Number(item.quantity) || 1)));
    const dbProduct = dbProductMap.get(item.id);
    if (!dbProduct) return json({ error: `Producto no encontrado: ${item.id}` }, 400);

    const variantOrCombo = item.combinationId || item.variantId;
    let realPrice = dbProduct.price;
    if (variantOrCombo && dbCombinationMap.has(variantOrCombo)) {
      realPrice = dbCombinationMap.get(variantOrCombo)!.price;
    } else if (variantOrCombo && dbVariantMap.has(variantOrCombo)) {
      realPrice = dbProduct.price + dbVariantMap.get(variantOrCombo)!.priceAdjustment;
    }

    serverSubtotal += realPrice * quantity;
    validatedItems.push({
      id: item.id,
      name: item.name || dbProduct.name,
      price: realPrice,
      quantity,
      variantCombinationId: (variantOrCombo && dbCombinationMap.has(variantOrCombo)) ? variantOrCombo : null,
      variantDescription: item.variantName || null,
      engraving: item.engraving ? JSON.stringify(item.engraving) : null,
    });

    if (variantOrCombo && dbCombinationMap.has(variantOrCombo)) {
      descuentos.push({ kind: 'combo', id: variantOrCombo, productId: dbCombinationMap.get(variantOrCombo)!.productId, quantity });
    } else if (variantOrCombo && dbVariantMap.has(variantOrCombo)) {
      descuentos.push({ kind: 'variant', id: variantOrCombo, productId: dbVariantMap.get(variantOrCombo)!.productId, quantity });
    } else {
      descuentos.push({ kind: 'product', id: item.id, productId: item.id, quantity });
    }
  }

  // Productos momentáneos: lo que se vende sin estar en el catálogo (un
  // arreglo, una pieza de encargo). Aquí ya estamos dentro de handlePosOrder,
  // al que solo se llega con isPos —admin y canal distinto de 'online'—, así
  // que aceptar precios escritos a mano es seguro: quien los escribe es la
  // tienda en su propio mostrador. Aun así pasan por normalizeAdHoc, que
  // acota nombre, precio y cantidad; el filtro de ahí no es contra un
  // atacante, es contra un dedo pegado al teclado.
  const adHocSum = adHocTotal(adHocItems);

  // Los momentáneos entran en el SUBTOTAL, no en additionalCharges. Son cosas
  // que el cliente compró y en el ticket tienen que leerse como artículos,
  // no como un cargo suelto al pie de la cuenta.
  const subtotalVenta = Math.round((serverSubtotal + adHocSum) * 100) / 100;

  const discount = Math.max(0, Math.min(subtotalVenta, Number(data.discount) || 0));

  // Tope de los montos adicionales.
  //
  // Antes era `serverSubtotal * 2`, y con el subtotal del catálogo en 0
  // —una venta de puros productos momentáneos— Math.min(0, X) dejaba el cargo
  // en 0: la venta se guardaba sin ese dinero y nadie se enteraba. Hasta
  // ahora no se notaba porque el checkout no dejaba llegar aquí sin
  // productos de catálogo; justo eso es lo que cambia en este mismo commit,
  // así que de no tocarlo se habría convertido en un cobro perdido.
  //
  // Ahora se calcula sobre el subtotal de la venta completa, con un piso
  // absoluto para que un cargo legítimo nunca se recorte a 0. No es una
  // defensa contra manipulación —esto es admin-only— sino contra un error
  // de captura.
  const TOPE_CARGOS = Math.max(subtotalVenta * 2, 5000);
  const additionalCharges = Math.max(0, Math.min(TOPE_CARGOS, Number(data.additionalCharges) || 0));

  const tax = Math.max(0, Number(data.tax) || 0);
  const serverTotal = subtotalVenta + additionalCharges + tax - discount;

  const clientTotal = Number(data.total) || 0;
  if (Math.abs(serverTotal - clientTotal) > AMOUNT_TOLERANCE && import.meta.env.DEV) {
    console.warn(`⚠️ Total mismatch: client=${clientTotal}, server=${serverTotal}`);
  }

  // Pago dividido: las partes tienen que sumar justo lo que cuesta la venta aquí,
  // no lo que creía el navegador. Con un solo método el total del servidor manda
  // y ya; con varios no hay forma de saber a cuál ajustarle la diferencia.
  const pagos = data.paymentMethod === PAGO_DIVIDIDO ? limpiarPartes(data.pagos) : [];
  if (data.paymentMethod === PAGO_DIVIDIDO && !cubrenElTotal(pagos, serverTotal)) {
    return json({
      error: `Los pagos no suman el total, que es de $${serverTotal.toFixed(2)}. Revisa los montos; si el total no coincide con el de la pantalla, cambió el precio de un producto: quítalo del carrito y vuelve a agregarlo.`,
    }, 409);
  }
  const paymentMethod: string = pagos.length ? metodoDe(pagos) : data.paymentMethod || 'Desconocido';

  // Lo que se queda debiendo: todo, si la venta es a crédito, o solo esa parte.
  const aCredito = pagos.length ? parteACredito(pagos) : paymentMethod === VENTA_A_CREDITO ? serverTotal : 0;
  if (aCredito > 0 && !data.clientId) {
    return json({ error: 'Selecciona un cliente para vender a crédito.' }, 400);
  }

  const orderId = uuidv4();
  const orderNumber = `ORD-${Date.now()}`;

  // ── Todas las escrituras, en un solo viaje ──
  //
  // Antes esto eran dos inserts sueltos aquí, y después el navegador llamaba
  // a /api/update-stock (que hacía un SELECT y un UPDATE por renglón, más dos
  // consultas por producto para recalcular el stock base) y, en ventas a
  // crédito, a updateClientBalance. Entre todo, más de veinte idas y vueltas
  // seguidas a la base de datos: eso era la tardanza que reportó la tienda.
  //
  // Ahora va todo en un db.batch, que es una sola petición y además una sola
  // transacción: o se guarda la venta completa con su stock, o no se guarda
  // nada. Antes podía quedar la orden registrada sin descontar stock si el
  // navegador se cerraba entre una llamada y la otra.
  const escrituras: any[] = [];

  escrituras.push(db.insert(orders).values({
    id: orderId,
    orderNumber,
    customerEmail,
    // Los momentáneos se guardan junto a la dirección, en su propia llave y
    // separados de extraCharges, porque order_items.productId es obligatorio
    // y con llave foránea a Product: un artículo sin producto de catálogo no
    // cabe ahí sin migrar la tabla. Van aparte de los montos adicionales a
    // propósito: si compartieran sitio, ni el detalle del pedido ni el ticket
    // podrían distinguir una venta de un cargo.
    shippingAddress: JSON.stringify({
      ...(data.shippingAddress || {}),
      ...(adHocItems.length ? { adHocItems } : {}),
      ...(pagos.length > 1 ? { pagos } : {}),
    }),
    subtotal: subtotalVenta,
    tax,
    total: serverTotal,
    paymentMethod,
    status: 'completed',
    createdAt: new Date(),
    clientId: data.clientId || null,
    externalReference: idempotencyKey,
  } as any));

  // Una venta de puros productos momentáneos no tiene renglones de catálogo, e
  // insertar una lista vacía es un error: la venta entera se perdía.
  if (validatedItems.length > 0) {
    escrituras.push(db.insert(order_items).values(validatedItems.map(item => ({
      id: uuidv4(),
      orderId,
      productId: item.id,
      productName: item.name,
      quantity: item.quantity,
      price: item.price,
      subtotal: item.price * item.quantity,
      variantCombinationId: item.variantCombinationId || null,
      variantDescription: item.variantDescription || null,
      engraving: item.engraving || null,
    })) as any));
  }

  // Stock. El mostrador puede vender aunque quede en negativo: el negativo es
  // la señal para revisar inventario, no para perder la venta.
  // Qué producto se recalcula sumando combinaciones y cuál sumando variantes:
  // si el producto tuvo aunque sea un renglón por combinación, manda esa.
  const resyncPorCombinacion = new Set<string>();
  const resyncPorVariante = new Set<string>();

  for (const d of descuentos) {
    if (d.kind === 'combo') {
      escrituras.push(
        db.update(ProductVariantCombination)
          .set({ stock: sql`${ProductVariantCombination.stock} - ${d.quantity}` } as any)
          .where(eq(ProductVariantCombination.id, d.id)),
      );
      resyncPorCombinacion.add(d.productId);
    } else if (d.kind === 'variant') {
      escrituras.push(
        db.update(ProductVariant)
          .set({ stock: sql`${ProductVariant.stock} - ${d.quantity}` } as any)
          .where(eq(ProductVariant.id, d.id)),
      );
      resyncPorVariante.add(d.productId);
    } else {
      escrituras.push(
        db.update(Product)
          .set({ stock: sql`${Product.stock} - ${d.quantity}` } as any)
          .where(eq(Product.id, d.id)),
      );
    }
  }

  // Product.stock queda como la suma de sus hijos. Va después de los
  // descuentos a propósito: el batch ejecuta en orden, así que la suma ya lee
  // el stock nuevo. Antes esto costaba dos SELECT por producto.
  for (const productId of resyncPorCombinacion) {
    escrituras.push(
      db.update(Product)
        .set({ stock: sql`(SELECT COALESCE(SUM(${ProductVariantCombination.stock}), 0) FROM ${ProductVariantCombination} WHERE ${ProductVariantCombination.productId} = ${productId})` } as any)
        .where(eq(Product.id, productId)),
    );
  }
  for (const productId of resyncPorVariante) {
    if (resyncPorCombinacion.has(productId)) continue;
    escrituras.push(
      db.update(Product)
        .set({ stock: sql`(SELECT COALESCE(SUM(${ProductVariant.stock}), 0) FROM ${ProductVariant} WHERE ${ProductVariant.productId} = ${productId})` } as any)
        .where(eq(Product.id, productId)),
    );
  }

  // Venta a crédito: el saldo del cliente entra en la misma transacción.
  // Si la venta no se guarda, el saldo tampoco se mueve.
  if (aCredito > 0) {
    escrituras.push(
      db.run(sql`UPDATE client SET saldo_actual = saldo_actual + ${aCredito} WHERE id = ${Number(data.clientId)}`),
    );
  }

  await db.batch(escrituras as any);

  return json({
    id: orderId,
    orderNumber,
    customerEmail,
    clientId: data.clientId || null,
    total: serverTotal,
    creditBalanceUpdated: aCredito > 0,
    message: 'Orden creada exitosamente',
  });
}
