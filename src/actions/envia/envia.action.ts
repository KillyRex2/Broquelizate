// src/actions/envia/envia.action.ts
import { defineAction } from 'astro:actions';
import { z } from 'astro:schema';
import { db, orders, order_items, User } from 'astro:db';
import { eq, and, desc, sql } from 'astro:db';
import { assertAdmin } from '../_guard';
import { saveQuote } from '@/utils/checkout';
import { esSoloIntento, estaSinPagar, movimientoPorEstado } from '@/utils/order-status';

// ============================================
// CONFIGURACIÓN DE API
// ============================================

// URLs de Envia.com
// Sandbox: https://api-test.envia.com
// Producción: https://api.envia.com
const ENVIA_API_URL = import.meta.env.ENVIA_API_URL || 'https://api.envia.com';
const ENVIA_TOKEN = import.meta.env.ENVIA_API_TOKEN;


// Headers base para todas las peticiones
const getHeaders = () => {
  if (!ENVIA_TOKEN) {
    console.error('❌ ENVIA_API_TOKEN no está configurado en las variables de entorno');
  }
  
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${ENVIA_TOKEN}`,
    'Accept': 'application/json'
  };
};

// ============================================
// HELPER: Convertir nombre de estado a código de 2 letras
// ============================================
function getStateCode(stateName: string): string {
  // Si ya es un código de 2 letras válido, retornarlo
  if (stateName.length === 2 && /^[A-Z]{2}$/i.test(stateName)) {
    return stateName.toUpperCase();
  }
  
  const stateCodes: Record<string, string> = {
    'aguascalientes': 'AG',
    'baja california': 'BC',
    'baja california sur': 'BS',
    'campeche': 'CM',
    'chiapas': 'CS',
    'chihuahua': 'CH',
    'coahuila': 'CO',
    'coahuila de zaragoza': 'CO',
    'colima': 'CL',
    'ciudad de mexico': 'DF',
    'cdmx': 'DF',
    'distrito federal': 'DF',
    'durango': 'DG',
    'guanajuato': 'GT',
    'guerrero': 'GR',
    'hidalgo': 'HG',
    'jalisco': 'JA',
    'mexico': 'EM',
    'estado de mexico': 'EM',
    'michoacan': 'MI',
    'michoacan de ocampo': 'MI',
    'morelos': 'MO',
    'nayarit': 'NA',
    'nuevo leon': 'NL',
    'oaxaca': 'OA',
    'puebla': 'PU',
    'queretaro': 'QT',
    'quintana roo': 'QR',
    'san luis potosi': 'SL',
    'sinaloa': 'SI',
    'sonora': 'SO',
    'tabasco': 'TB',
    'tamaulipas': 'TM',
    'tlaxcala': 'TL',
    'veracruz': 'VE',
    'veracruz de ignacio de la llave': 'VE',
    'yucatan': 'YU',
    'zacatecas': 'ZA'
  };
  
  const normalized = stateName.toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  
  return stateCodes[normalized] || stateName.substring(0, 2).toUpperCase();
}

// ============================================
// HELPER: Obtener estado de México por código postal
// ============================================
function getStateFromPostalCode(postalCode: string): string {
  const stateRanges: { [key: string]: [number, number][] } = {
    'AG': [[20000, 20999]],
    'BC': [[21000, 22999]],
    'BS': [[23000, 23999]],
    'CM': [[24000, 24999]],
    'CS': [[29000, 30999]],
    'CH': [[31000, 33999]],
    'CO': [[25000, 27999]],
    'CL': [[28000, 28999]],
    'DF': [[1000, 16999]],
    'DG': [[34000, 35999]],
    'GT': [[36000, 38999]],
    'GR': [[39000, 41999]],
    'HG': [[42000, 43999]],
    'JA': [[44000, 49999]],
    'EM': [[50000, 57999]],
    'MI': [[58000, 61999]],
    'MO': [[62000, 62999]],
    'NA': [[63000, 63999]],
    'NL': [[64000, 67999]],
    'OA': [[68000, 71999]],
    'PU': [[72000, 75999]],
    'QT': [[76000, 76999]],
    'QR': [[77000, 77999]],
    'SL': [[78000, 79999]],
    'SI': [[80000, 82999]],
    'SO': [[83000, 85999]],
    'TB': [[86000, 86999]],
    'TM': [[87000, 89999]],
    'TL': [[90000, 90999]],
    'VE': [[91000, 96999]],
    'YU': [[97000, 97999]],
    'ZA': [[98000, 99999]],
  };
  
  const cpNum = parseInt(postalCode);
  for (const [state, ranges] of Object.entries(stateRanges)) {
    for (const [min, max] of ranges) {
      if (cpNum >= min && cpNum <= max) {
        return state;
      }
    }
  }
  
  return 'DG';
}

// ============================================
// HELPER: Normalizar peso para evitar bug de sandbox
// El sandbox de Envia.com tiene un bug con pesos decimales
// ============================================
function normalizeWeight(weight: number): number {
  // Peso mínimo de 1 kg para evitar bug del sandbox
  // En producción puedes cambiar esto a: return Math.max(0.1, weight);
  return Math.max(1, Math.ceil(weight));
}

// ============================================
// TIPOS DE DATOS
// ============================================

export interface ShippingRate {
  carrier: string;
  carrierLogo?: string;
  /** Clave de la API ("express", "ground"). Es lo que se le manda a Envia. */
  service: string;
  /** Nombre legible ("Estafeta Siguiente Día"). Solo para mostrar. */
  serviceName?: string;
  serviceId?: string;
  deliveryDays: number;
  totalPrice: number;
  currency: string;
}

export interface TrackingInfo {
  trackingNumber: string;
  carrier: string;
  status: string;
  statusCode: string;
  estimatedDelivery: string | null;
  currentLocation: string;
  events: TrackingEvent[];
  lastUpdate: string;
}

export interface TrackingEvent {
  date: string;
  time: string;
  description: string;
  location: string;
  status: string;
}

export interface ShippingLabel {
  labelId: string;
  trackingNumber: string;
  labelUrl: string;
  carrier: string;
  service: string;
  cost: number;
}

// ============================================
// ACTION: COTIZAR ENVÍO
// ============================================

/** Cuántas opciones ve el cliente como máximo. */
const MAX_OPCIONES = 4;

/**
 * Deja solo las tarifas que le dicen algo distinto al cliente.
 *
 * Al cotizar ocho paqueterías vuelven muchas líneas, y varias son la misma
 * oferta con otro nombre. Mostrarlas todas no es darle a elegir: es pedirle
 * que compare cosas idénticas en la pantalla donde más caro sale dudar.
 *
 * Dos pasos:
 *
 *   1. Fuera las repetidas exactas (misma paquetería, servicio, precio y
 *      días). Son ruido puro.
 *   2. Fuera las dominadas: si otra opción es a la vez igual o más barata
 *      e igual o más rápida, esta no tiene razón de existir. Nadie elegiría
 *      pagar más por llegar después.
 *
 * Lo que queda es una escalera: ordenada por precio, cada opción siguiente
 * cuesta más pero llega antes. Esa propiedad es la que usan las etiquetas
 * del checkout, así que conviene no romperla al tocar esto.
 */
export function depurarTarifas(rates: ShippingRate[]): ShippingRate[] {
  const conPrecio = rates.filter(r => r.totalPrice > 0 && Number.isFinite(r.deliveryDays));

  const vistas = new Set<string>();
  const unicas = conPrecio.filter(r => {
    const llave = `${r.carrier}|${r.service}|${r.totalPrice}|${r.deliveryDays}`;
    if (vistas.has(llave)) return false;
    vistas.add(llave);
    return true;
  });

  // Más barata primero; a igual precio, la que llega antes.
  const ordenadas = [...unicas].sort(
    (a, b) => a.totalPrice - b.totalPrice || a.deliveryDays - b.deliveryDays,
  );

  const resultado: ShippingRate[] = [];
  for (const r of ordenadas) {
    // Como van de menor a mayor precio, basta mirar la última aceptada:
    // si llega igual o antes que esta, esta no aporta nada.
    const anterior = resultado[resultado.length - 1];
    if (anterior && anterior.deliveryDays <= r.deliveryDays) continue;
    resultado.push(r);
  }

  return resultado.slice(0, MAX_OPCIONES);
}

const AVAILABLE_CARRIERS = ['fedex', 'dhl', 'estafeta', 'redpack', 'ups', 'paquetexpress', '99minutos', 'sendex'];

/**
 * Cuánto se le espera a una paquetería antes de seguir sin ella.
 *
 * Se cotizan ocho en paralelo con Promise.all, que termina cuando termina
 * la ÚLTIMA. El 11 de noviembre 'sendex' no contestó nunca y el cliente se
 * quedó 29 segundos mirando el spinner del checkout —las otras siete ya
 * habían respondido en el primer segundo—. Una paquetería caída no puede
 * secuestrar la cotización completa: a los 8 segundos se la da por perdida
 * y se cotiza con las que sí contestaron.
 */
const TIEMPO_MAXIMO_POR_PAQUETERIA = 8000;

/**
 * Precio por debajo del cual una tarifa se considera un error, no una oferta.
 *
 * OJO, esto hay que confirmarlo con la tienda. En los logs del 11 de
 * noviembre, UPS cotizó un envío nacional en $11.60 (basePrice 10 + IVA
 * 1.60). Eso no es un envío: es una tarifa de prueba o mal configurada en
 * la cuenta de Envia. Y es justo la clase de dato que más daño hace, porque
 * al ser el más barato se convierte en "MEJOR PRECIO", el servidor lo
 * guarda como cotización y es lo que se le cobra al cliente. La tienda
 * pagaría los ~$200 reales y cobraría $11.60, en cada pedido, sin que
 * apareciera como error en ningún lado.
 *
 * Un paquete nacional en México no baja de ~$40. Si algún día la tienda
 * negocia una tarifa real más baja, hay que bajar este número: por eso se
 * registra en el log cada vez que descarta algo, para que se vea y no se
 * quede escondido como una regla que nadie recuerda.
 */
const PRECIO_MINIMO_PLAUSIBLE = 40;

/**
 * Precio final de una tarifa de Envia, impuestos y cargos incluidos.
 *
 * El campo es 'totalPrice'. El código leía 'total', 'total_pricing' y
 * 'base_price', que no existen en la respuesta, así que TODAS las tarifas
 * salían en 0 y el filtro de abajo las descartaba: de ahí el "0 crudas"
 * con ocho paqueterías cotizando bien.
 *
 * El respaldo suma las partes por si algún día falta el total. Importa que
 * incluya impuestos y cargos: en Estafeta eran $136.21 de base pero $177.72
 * a pagar, y cobrar la base sería regalar $41 por pedido.
 */
export function precioDeTarifa(rate: any): number {
  const total = Number(rate?.totalPrice);
  if (Number.isFinite(total) && total > 0) return Math.round(total * 100) / 100;

  const suma = [
    'basePrice', 'basePriceTaxes',
    'additionalCharges', 'additionalChargesTaxes',
    'additionalServices', 'additionalServicesTaxes',
    'insurance', 'extendedFare', 'importFee', 'customKeyCost',
  ].reduce((acumulado, campo) => {
    const valor = Number(rate?.[campo]);
    return acumulado + (Number.isFinite(valor) ? valor : 0);
  }, 0);

  // Sumar decimales en binario deja cosas como 301.84000000000003, y esto
  // es un precio que alguien va a pagar: se redondea a centavos antes de
  // que llegue a la pantalla o a la base.
  return Math.round(suma * 100) / 100;
}

/**
 * Días de entrega, tirando a lo pesimista.
 *
 * Envia manda dos señales y no siempre coinciden: 'deliveryDate.
 * dateDifference' (un número) y 'deliveryEstimate' (texto: "Día siguiente",
 * "2-4 días"). En los logs, DHL decía dateDifference 1 y a la vez "2-4
 * días". Se toma la MAYOR de las dos a propósito: prometer mañana y llegar
 * en cuatro días es una queja; decir cuatro y llegar en dos, una sorpresa
 * agradable. El cliente ya pagó, no hay nada que ganar con el optimismo.
 *
 * El código leía 'days' y 'estimated_delivery', que tampoco existen:
 * parseInt(undefined) → NaN, y NaN rompía el orden de las opciones.
 */
export function diasDeEntrega(rate: any): number {
  const candidatos: number[] = [];

  const diferencia = Number(rate?.deliveryDate?.dateDifference);
  if (Number.isFinite(diferencia) && diferencia > 0) candidatos.push(Math.ceil(diferencia));

  const texto = String(rate?.deliveryEstimate ?? '');
  const numeros = texto.match(/\d+/g);
  if (numeros?.length) {
    candidatos.push(Math.max(...numeros.map(Number)));
  } else if (/siguiente|mañana|next/i.test(texto)) {
    candidatos.push(1);
  }

  // Sin ninguna señal usable se asume una semana, que es lo bastante
  // pesimista para no comprometer a la tienda con una fecha inventada.
  return candidatos.length ? Math.max(...candidatos) : 7;
}

/**
 * Una tarifa de Envia, con los nombres de campo que de verdad manda.
 *
 * Cuidado con 'service': Envia manda dos cosas distintas y NO son
 * intercambiables.
 *
 *   · service            → "express", "ground", "saver". La clave de la API.
 *   · serviceDescription → "Estafeta Siguiente Día". El texto para la gente.
 *
 * 'service' tiene que seguir siendo la clave, porque ese mismo valor:
 *   1. se guarda en la orden y viaja hasta shipment.service al generar la
 *      guía —Envia rechaza "Estafeta Siguiente Día" ahí—, y
 *   2. es con lo que admin/orders/[id] comprueba que la guía que se va a
 *      generar sea la que el cliente pagó.
 *
 * Por eso el nombre legible va en 'serviceName', aparte. Meterlo en
 * 'service' se vería bien en el checkout y rompería la generación de guías,
 * que es un error que solo se descubre gastando saldo real.
 */
export function leerTarifa(rate: any, carrierPedido: string): ShippingRate {
  const descripcion = typeof rate?.serviceDescription === 'string'
    ? rate.serviceDescription.trim()
    : '';

  return {
    carrier: rate?.carrier || carrierPedido,
    service: rate?.service || descripcion || 'Estándar',
    serviceName: descripcion || undefined,
    serviceId: rate?.serviceId != null ? String(rate.serviceId) : undefined,
    deliveryDays: diasDeEntrega(rate),
    totalPrice: precioDeTarifa(rate),
    currency: rate?.currency || 'MXN',
  };
}

export const getShippingRates = defineAction({
  accept: 'json',
  input: z.object({
    originPostalCode: z.string(),
    destinationPostalCode: z.string().regex(/^\d{5}$/, 'Código postal inválido'),
    destinationCity: z.string().optional(),
    destinationState: z.string().optional(),
    weight: z.number(),
    length: z.number(),
    width: z.number(),
    height: z.number(),
  }),
  handler: async (input, context) => {
    // Rate limiting básico por IP/sesión — no permitir spam de cotizaciones
    const safeWeight = normalizeWeight(input.weight);
    
    console.log('📦 Cotizando envío:', {
      origen: input.originPostalCode,
      destino: input.destinationPostalCode,
      pesoOriginal: input.weight,
      pesoNormalizado: safeWeight,
      dimensiones: `${input.length}x${input.width}x${input.height}`
    });

    if (!ENVIA_TOKEN) {
      console.error('❌ Token no configurado');
      return {
        success: false,
        rates: [],
        error: 'Token de API no configurado. Verifica tu archivo .env'
      };
    }

    try {
      const destCity = input.destinationCity || 'Ciudad';
      const rawState = input.destinationState || getStateFromPostalCode(input.destinationPostalCode);
      const destState = getStateCode(rawState);
      
      console.log('📤 Destino:', { 
        city: destCity, 
        state: destState, 
        rawState: rawState,
        postalCode: input.destinationPostalCode 
      });
      console.log('🚚 Consultando carriers:', AVAILABLE_CARRIERS.join(', '));

      const quoteWithCarrier = async (carrier: string): Promise<ShippingRate[]> => {
        const requestBody = {
          origin: {
            name: "Broquelizate",
            company: "Broquelizate",
            email: "contacto@broquelizate.com",
            phone: "8714617696",
            street: "Calle Escobedo esquina con Bravo",
            number: "222",
            district: "Colonia Centro",
            city: "Gómez Palacio",
            state: "DG",
            country: "MX",
            postalCode: input.originPostalCode,
          },
          destination: {
            name: "Cliente",
            phone: "0000000000",
            email: "cliente@email.com",
            street: "Calle Principal",
            number: "1",
            district: "Centro",
            city: destCity,
            state: destState,
            country: "MX",
            postalCode: input.destinationPostalCode,
          },
          packages: [{
            content: "Joyería",
            amount: 1,
            type: "box",
            weight: safeWeight, // ✅ Usar peso normalizado
            insurance: 0,
            declaredValue: 500,
            weightUnit: "KG",
            lengthUnit: "CM",
            dimensions: {
              length: input.length,
              width: input.width,
              height: input.height
            }
          }],
          shipment: {
            carrier: carrier,
            type: 1
          },
          settings: {
            currency: "MXN",
            printFormat: "PDF",
            printSize: "PAPER_7X4.75"
          }
        };

        const corte = new AbortController();
        const reloj = setTimeout(() => corte.abort(), TIEMPO_MAXIMO_POR_PAQUETERIA);

        try {
          const response = await fetch(`${ENVIA_API_URL}/ship/rate/`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${ENVIA_TOKEN}`,
              'Accept': 'application/json'
            },
            body: JSON.stringify(requestBody),
            signal: corte.signal
          });

          const responseText = await response.text();
          const data = JSON.parse(responseText);

          if (data.meta === 'error' || data.error || !response.ok) {
            console.log(`  ⚠️ ${carrier}: ${data.error?.message || 'Sin cotización'}`);
            console.log(`     respuesta: ${responseText.slice(0, 600)}`);
            return [];
          }

          let rates: ShippingRate[] = [];

          if (data.data && Array.isArray(data.data)) {
            rates = data.data.map((rate: any) => leerTarifa(rate, carrier));
          } else {
            // Antes había aquí una rama que leía data.total y data.service
            // del objeto raíz. Esos campos no existen: Envia siempre manda
            // las tarifas dentro de data[]. Lo único que lograba era
            // fabricar una tarifa en $0 que el filtro tiraba después.
            console.warn(`  ⚠️ ${carrier}: respuesta sin data[]: ${responseText.slice(0, 300)}`);
          }

          // Aquí había un respaldo que, si la paquetería no devolvía
          // precio, inventaba un Estafeta de $150 a 4 días. Corría una vez
          // POR PAQUETERÍA, así que el checkout mostraba la misma línea
          // falsa repetida tantas veces como paqueterías respondieran sin
          // tarifa. Y lo caro no era lo visual: ese precio se guardaba como
          // cotización y era el que el servidor le cobraba al cliente al
          // pagar. Si el envío real costaba más, la diferencia la ponía la
          // tienda en cada pedido, sin que nadie se enterara.
          //
          // Mejor no vender a domicilio que cobrar un precio inventado: sin
          // tarifas reales el checkout avisa y el cliente puede escribir
          // por WhatsApp.
          // Las que traen un precio que no puede ser real se descartan y se
          // registran por separado: no es lo mismo "no cotizó" que "cotizó
          // una barbaridad". Ver PRECIO_MINIMO_PLAUSIBLE arriba.
          const sospechosas = rates.filter(r => r.totalPrice > 0 && r.totalPrice < PRECIO_MINIMO_PLAUSIBLE);
          for (const r of sospechosas) {
            console.warn(
              `  🚩 ${carrier}: se descarta "${r.serviceName || r.service}" a $${r.totalPrice} ` +
              `(mínimo plausible $${PRECIO_MINIMO_PLAUSIBLE}). Revisar esa tarifa en la cuenta de Envia.`,
            );
          }

          const utiles = rates.filter(r => r.totalPrice >= PRECIO_MINIMO_PLAUSIBLE);
          if (utiles.length === 0 && rates.length > sospechosas.length) {
            // La respuesta completa solo cuando algo va mal: con ocho
            // paqueterías, registrarla siempre llena los logs de ruido y
            // esconde justo lo que hay que leer. Este caso es el que más
            // despista —Envia SÍ cotizó, pero el precio no se está
            // leyendo— así que se deja a la vista el objeto original.
            console.warn(`  ⚠️ ${carrier}: respondió ${rates.length} tarifa(s) sin precio; se descartan.`);
            console.warn(`     revisar nombres de campo en: ${responseText.slice(0, 600)}`);
          }
          if (utiles.length > 0) {
            console.log(`  ✅ ${carrier}: ${utiles.length} cotización(es)`);
          }
          return utiles;
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            console.warn(`  ⏱️ ${carrier}: no respondió en ${TIEMPO_MAXIMO_POR_PAQUETERIA / 1000}s; se sigue sin ella.`);
          } else {
            console.log(`  ❌ ${carrier}: Error de conexión`, error instanceof Error ? error.message : error);
          }
          return [];
        } finally {
          clearTimeout(reloj);
        }
      };

      const allRatesPromises = AVAILABLE_CARRIERS.map(carrier => quoteWithCarrier(carrier));
      const allRatesArrays = await Promise.all(allRatesPromises);
      const crudas = allRatesArrays.flat();
      const allRates = depurarTarifas(crudas);

      console.log(`✅ Cotizaciones: ${crudas.length} crudas → ${allRates.length} tras depurar`);

      if (allRates.length === 0) {
        return {
          success: false,
          rates: [],
          error: 'No se encontraron cotizaciones disponibles. Verifica que tienes paqueterías activadas en tu cuenta de Envia.com'
        };
      }

      // Se guarda la cotización: al pagar, el servidor toma el precio de aquí
      // (con el quoteId), no del navegador.
      let quoteId: string;
      try {
        quoteId = await saveQuote(input.destinationPostalCode, safeWeight, allRates);
      } catch (e) {
        console.error('❌ No se pudo guardar la cotización:', e);
        return { success: false, rates: [], error: 'No pudimos guardar tu cotización. Intenta de nuevo.' };
      }

      return { success: true, rates: allRates, quoteId };
    } catch (error) {
      console.error('❌ Error getting shipping rates:', error);
      return { 
        success: false, 
        rates: [],
        error: error instanceof Error ? error.message : 'Error desconocido al cotizar' 
      };
    }
  }
});

// ============================================
// ACTION: CREAR ETIQUETA DE ENVÍO
// ============================================

export const createShippingLabel = defineAction({
  accept: 'json',
  input: z.object({
    orderId: z.string(),
    carrier: z.string(),
    service: z.string(),
    origin: z.object({
      name: z.string(),
      street: z.string(),
      number: z.string(),
      district: z.string(),
      city: z.string(),
      state: z.string(),
      postalCode: z.string(),
      phone: z.string(),
      email: z.string(),
    }),
    destination: z.object({
      name: z.string(),
      street: z.string(),
      number: z.string(),
      district: z.string(),
      city: z.string(),
      state: z.string(),
      postalCode: z.string(),
      phone: z.string(),
      email: z.string(),
    }),
    package: z.object({
      weight: z.number(),
      length: z.number(),
      width: z.number(),
      height: z.number(),
    }),
  }),
  handler: async (input, context) => {
    // Generar una guía cuesta saldo de Envia: solo admin (antes bastaba con tener sesión).
    assertAdmin(context);

    // Una guía por pedido, y nunca para "Recoger en tienda".
    const existing = await db.select().from(orders).where(eq(orders.id, input.orderId)).get();
    if (!existing) {
      return { success: false, error: 'Pedido no encontrado' };
    }
    if (estaSinPagar(existing.status)) {
      return { success: false, error: 'Este pedido no está pagado. No se generó la guía.' };
    }
    if ((existing as any).deliveryMethod === 'pickup') {
      return { success: false, error: 'Este pedido es para recoger en tienda: no lleva guía de envío.' };
    }
    if (existing.trackingNumber) {
      return { success: false, error: `Este pedido ya tiene guía (${existing.trackingNumber}). No se generó otra.` };
    }

    const safeWeight = normalizeWeight(input.package.weight);
    
    console.log('🏷️ Creando etiqueta de envío:', {
      orderId: input.orderId,
      carrier: input.carrier,
      service: input.service,
      pesoOriginal: input.package.weight,
      pesoNormalizado: safeWeight
    });

    try {
      const requestBody = {
        origin: {
          name: input.origin.name,
          company: input.origin.name,
          email: input.origin.email,
          phone: input.origin.phone,
          street: input.origin.street,
          number: input.origin.number,
          district: input.origin.district,
          city: input.origin.city,
          state: getStateCode(input.origin.state),
          country: "MX",
          postalCode: input.origin.postalCode,
          reference: ""
        },
        destination: {
          name: input.destination.name,
          company: "",
          email: input.destination.email,
          phone: input.destination.phone,
          street: input.destination.street,
          number: input.destination.number,
          district: input.destination.district,
          city: input.destination.city,
          state: getStateCode(input.destination.state),
          country: "MX",
          postalCode: input.destination.postalCode,
          reference: ""
        },
        packages: [{
          content: "Joyería - Broquelizate",
          amount: 1,
          type: "box",
          weight: safeWeight, // ✅ Usar peso normalizado
          insurance: 0,
          declaredValue: 500,
          weightUnit: "KG",
          lengthUnit: "CM",
          dimensions: {
            length: input.package.length,
            width: input.package.width,
            height: input.package.height
          }
        }],
        shipment: {
          carrier: input.carrier.toLowerCase(),
          service: input.service,
          type: 2
        },
        settings: {
          currency: "MXN",
          printFormat: "PDF",
          printSize: "PAPER_7X4.75",
          comments: `Orden: ${input.orderId}`
        }
      };

      console.log('📤 Label request:', JSON.stringify(requestBody, null, 2));

      const response = await fetch(`${ENVIA_API_URL}/ship/generate/`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(requestBody)
      });

      const responseText = await response.text();
      console.log('📥 Label response status:', response.status);
      console.log('📥 Label response:', responseText);

      if (!response.ok) {
        let errorMessage = `Error ${response.status}`;
        try {
          const errorData = JSON.parse(responseText);
          errorMessage = errorData.message || errorData.error?.message || JSON.stringify(errorData);
        } catch {
          errorMessage = responseText || errorMessage;
        }
        throw new Error(errorMessage);
      }

      const data = JSON.parse(responseText);
      
      if (data.meta === 'error' || data.error) {
        const errorInfo = data.error || {};
        const errorMessage = errorInfo.message || errorInfo.description || 'Error desconocido de la API';
        console.error('❌ Error de API Envia.com:', errorMessage);
        throw new Error(errorMessage);
      }
      
      const labelData = data.data || data;
      
      if (!labelData.tracking_number && !labelData.trackingNumber && !labelData.carrier_tracking_number) {
        console.error('❌ Respuesta sin número de tracking:', data);
        throw new Error('La API no devolvió un número de tracking válido');
      }
      
      const label: ShippingLabel = {
        labelId: labelData.label_id || labelData.shipment_id || labelData.id || '',
        trackingNumber: labelData.tracking_number || labelData.trackingNumber || labelData.carrier_tracking_number || '',
        labelUrl: labelData.label || labelData.label_url || labelData.pdf_url || '',
        carrier: labelData.carrier || input.carrier,
        service: labelData.service || input.service,
        cost: parseFloat(labelData.total || labelData.total_price || labelData.amount || '0')
      };

      console.log('✅ Etiqueta creada:', label);

      if (label.trackingNumber) {
        await saveTrackingToDatabase(input.orderId, label);

        // Avisarle al cliente con su número de rastreo. Después de guardar,
        // nunca antes: el correo lee la guía de la base.
        const { notificarEnvio } = await import('@/utils/order-emails');
        await notificarEnvio({
          orderId: input.orderId,
          siteUrl: import.meta.env.PUBLIC_SITE_URL,
        });
      }

      return { success: true, label };
    } catch (error) {
      console.error('❌ Error creating shipping label:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Error desconocido al crear etiqueta' 
      };
    }
  }
});

// ============================================
// ACTION: RASTREAR ENVÍO
// ============================================

export const trackShipment = defineAction({
  accept: 'json',
  input: z.object({
    trackingNumber: z.string(),
    carrier: z.string().optional(),
  }),
  handler: async (input, context) => {
    if (!context.locals.isLoggedIn) throw new Error('No autorizado');

    try {
      const trackingInfo = await fetchTrackingInfo(input.trackingNumber, input.carrier);
      
      if (!trackingInfo) {
        throw new Error('No se pudo obtener información de tracking');
      }

      return { success: true, tracking: trackingInfo };
    } catch (error) {
      console.error('❌ Error tracking shipment:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Error desconocido' 
      };
    }
  }
});

// ============================================
// ACTION: OBTENER ENVÍOS DE USUARIO
// ============================================

export const getUserShipments = defineAction({
  accept: 'json',
  input: z.object({
    userId: z.string().optional(),
    clientId: z.number().optional(),
    customerEmail: z.string().optional(),
  }),
  handler: async (input, context) => {
    // Un cliente solo ve SUS pedidos. Antes cualquiera podía pedir los de otro email.
    const isAdmin = !!context?.locals?.isAdmin;
    const sessionEmail: string | undefined = context?.locals?.user?.email;
    if (!isAdmin && !sessionEmail) {
      return { success: false, shipments: [], error: 'Inicia sesión para ver tus pedidos' };
    }
    const criteria = isAdmin
      ? input
      : { userId: undefined, clientId: undefined, customerEmail: sessionEmail };

    try {
      const userOrders = (await getOrdersFromDatabase(
        criteria.userId,
        criteria.clientId,
        criteria.customerEmail
      )).filter(o => !esSoloIntento(o));
      
      console.log(`📦 Pedidos encontrados: ${userOrders.length}`);

      const shipmentsWithTracking = await Promise.all(
        userOrders.map(async (order) => {
          let tracking: TrackingInfo | null = null;
          
          if (order.trackingNumber && order.carrier) {
            try {
              tracking = await fetchTrackingInfo(order.trackingNumber, order.carrier);
            } catch (e) {
              console.warn('No se pudo obtener tracking para:', order.trackingNumber);
            }
          }
          
          return {
            orderId: order.id,
            orderNumber: order.orderNumber,
            orderDate: order.createdAt,
            products: order.items.map(item => item.productName),
            total: order.total,
            status: order.status,
            trackingNumber: order.trackingNumber,
            carrier: order.carrier,
            tracking
          };
        })
      );

      return { success: true, shipments: shipmentsWithTracking };
    } catch (error) {
      console.error('❌ Error getting user shipments:', error);
      return { 
        success: false, 
        shipments: [],
        error: error instanceof Error ? error.message : 'Error desconocido' 
      };
    }
  }
});

// ============================================
// ACTION: ACTUALIZAR ESTADO DE ORDEN
// ============================================

export const updateOrderStatus = defineAction({
  accept: 'json',
  input: z.object({
    orderId: z.string(),
    status: z.enum(['pending', 'paid', 'processing', 'shipped', 'completed', 'cancelled']),
  }),
  handler: async (input, context) => {
    assertAdmin(context); // antes no tenía ninguna protección
    try {
      // ── Inventario ──
      // Cancelar una venta tiene que devolver las piezas al almacén, y
      // revivirla volver a sacarlas. La decisión se toma comparando el
      // estado ANTERIOR con el nuevo, no mirando solo el nuevo: así
      // cancelar dos veces (el botón y el desplegable hacen lo mismo) no
      // devuelve el inventario dos veces. Sin esa comparación, cada clic de
      // más inflaría el stock en silencio.
      const [previo] = await db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, input.orderId));

      if (!previo) {
        return { success: false, error: 'No se encontró el pedido.' };
      }

      const { aplicarStockDePedido } = await import('@/utils/stock');

      // Un pedido 'pending' nunca llegó a descontar (eso pasa en pending →
      // paid), así que cancelarlo no debe devolver nada: le estaría regalando
      // piezas al inventario.
      const movimiento = movimientoPorEstado(previo.status, input.status);

      await db.update(orders)
        .set({ 
          status: input.status,
          updatedAt: new Date()
        } as any)
        .where(eq(orders.id, input.orderId));

      let stock: { aplicados: number; sinResolver: any[] } | null = null;

      if (movimiento !== 0) {
        try {
          stock = await aplicarStockDePedido(input.orderId, movimiento);
        } catch (e) {
          // El cambio de estado ya quedó guardado y es lo que el admin pidió.
          // Si el inventario falla, se avisa en vez de deshacer la operación
          // completa y dejarlo sin saber qué pasó.
          console.error('⚠️ Estado actualizado pero el inventario no se pudo ajustar:', input.orderId, e);
          return {
            success: true,
            message: 'Estado actualizado, pero el inventario no se pudo ajustar. Revísalo a mano.',
            stockError: true,
          };
        }
      }

      return {
        success: true,
        message: 'Status actualizado correctamente',
        stockDevuelto: movimiento === 1,
        stockTomado: movimiento === -1,
        renglonesAjustados: stock?.aplicados ?? 0,
        sinResolver: stock?.sinResolver ?? [],
      };
    } catch (error) {
      console.error('❌ Error updating order status:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Error desconocido' 
      };
    }
  }
});

// ============================================
// ACTION: ACTUALIZAR DIRECCIÓN DE ENVÍO DE ORDEN
// ============================================

export const updateOrderShippingAddress = defineAction({
  accept: 'json',
  input: z.object({
    orderId: z.string(),
    shippingAddress: z.object({
      streetAddress: z.string(),
      city: z.string(),
      state: z.string(),
      zip: z.string(),
      country: z.string(),
    }),
  }),
  handler: async (input, context) => {
    assertAdmin(context); // antes bastaba con tener sesión
    try {
      // En una venta de mostrador este campo también guarda cómo se pagó, los
      // montos adicionales y los productos momentáneos: corregir la dirección
      // no debe borrarlos.
      const [pedido] = await db.select({ guardado: orders.shippingAddress }).from(orders).where(eq(orders.id, input.orderId));
      let anterior: Record<string, unknown> = {};
      try { anterior = JSON.parse(pedido?.guardado || '{}') || {}; } catch { /* ilegible: no hay nada que conservar */ }
      const { extraCharges, additionalChargeDescription, adHocItems, pagos } = anterior;

      const shippingAddressJson = JSON.stringify({
        ...input.shippingAddress, extraCharges, additionalChargeDescription, adHocItems, pagos,
      });

      await db.update(orders)
        .set({
          shippingAddress: shippingAddressJson,
          updatedAt: new Date()
        } as any)
        .where(eq(orders.id, input.orderId));

      return { success: true, message: 'Dirección de envío actualizada' };
    } catch (error) {
      console.error('❌ Error updating order shipping address:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Error desconocido' 
      };
    }
  }
});

// ============================================
// ACTION: OBTENER PERFIL DE USUARIO
// ============================================

export const getUserProfile = defineAction({
  accept: 'json',
  input: z.object({}),
  handler: async (input, context) => {
    try {
      const email = context.locals.user?.email;
      if (!email) throw new Error('No autorizado');

      const users = await db
        .select()
        .from(User)
        .where(eq(User.email, email))
        .all();

      const user = users[0];
      if (!user) {
        return { success: false, error: 'Usuario no encontrado' };
      }

      let shippingAddress = {
        streetAddress: '',
        city: '',
        state: '',
        zip: '',
        country: 'México'
      };

      if (user.shippingAddress) {
        try {
          shippingAddress = JSON.parse(user.shippingAddress);
        } catch (e) {
          console.error('Error parsing shipping address:', e);
        }
      }

      return {
        success: true,
        user: {
          name: user.name,
          email: user.email,
          phone: user.phone || '',
          shippingAddress
        }
      };
    } catch (error) {
      console.error('❌ Error getting user profile:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Error desconocido' 
      };
    }
  }
});

// ============================================
// ACTION: ACTUALIZAR PERFIL DE USUARIO
// ============================================

export const updateUserProfile = defineAction({
  accept: 'json',
  input: z.object({
    name: z.string().min(1, 'El nombre es requerido'),
    phone: z.string().optional(),
  }),
  handler: async (input, context) => {
    try {
      const email = context.locals.user?.email;
      if (!email) throw new Error('No autorizado');

      await db.update(User)
        .set({
          name: input.name,
          phone: input.phone || null,
          updatedAt: new Date(),
        } as any)
        .where(eq(User.email, email));

      return { success: true, message: 'Información actualizada correctamente' };
    } catch (error) {
      console.error('❌ Error updating user profile:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Error desconocido' 
      };
    }
  }
});

// ============================================
// ACTION: ACTUALIZAR DIRECCIÓN DE ENVÍO DE USUARIO
// ============================================

export const updateShippingAddress = defineAction({
  accept: 'json',
  input: z.object({
    shippingAddress: z.object({
      streetAddress: z.string().min(1, 'La dirección es requerida'),
      city: z.string().min(1, 'La ciudad es requerida'),
      state: z.string().min(1, 'El estado es requerido'),
      zip: z.string().regex(/^\d{5}$/, 'Código postal inválido'),
      country: z.string().min(1, 'El país es requerido'),
    }),
  }),
  handler: async (input, context) => {
    try {
      const email = context.locals.user?.email;
      if (!email) throw new Error('No autorizado');

      const shippingAddressJson = JSON.stringify(input.shippingAddress);

      await db.update(User)
        .set({
          shippingAddress: shippingAddressJson,
          updatedAt: new Date(),
        } as any)
        .where(eq(User.email, email));

      return { success: true, message: 'Dirección actualizada correctamente' };
    } catch (error) {
      console.error('❌ Error updating shipping address:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Error desconocido' 
      };
    }
  }
});

// ============================================
// ACTION: OBTENER PERFIL POR EMAIL
// ============================================

export const getUserProfileByEmail = defineAction({
  accept: 'json',
  input: z.object({
    email: z.string().email('Email inválido'),
  }),
  handler: async (input, context) => {
    // Devuelve teléfono y dirección de cualquier usuario: solo admin.
    assertAdmin(context);
    try {
      const users = await db
        .select()
        .from(User)
        .where(eq(User.email, input.email))
        .all();

      const user = users[0];
      if (!user) {
        return { success: false, error: 'Usuario no encontrado' };
      }

      let shippingAddress = {
        streetAddress: '',
        city: '',
        state: '',
        zip: '',
        country: 'México'
      };

      if (user.shippingAddress) {
        try {
          shippingAddress = JSON.parse(user.shippingAddress);
        } catch (e) {
          console.error('Error parsing shipping address:', e);
        }
      }

      return {
        success: true,
        user: {
          name: user.name,
          email: user.email,
          phone: user.phone || '',
          shippingAddress
        }
      };
    } catch (error) {
      console.error('❌ Error getting user profile by email:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Error desconocido' 
      };
    }
  }
});

// ============================================
// FUNCIONES AUXILIARES
// ============================================

async function fetchTrackingInfo(trackingNumber: string, carrier?: string): Promise<TrackingInfo | null> {
  try {
    const requestBody = {
      trackingNumbers: [trackingNumber],
      carrier: carrier || undefined
    };

    const response = await fetch(`${ENVIA_API_URL}/ship/tracking/`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
      console.error('Tracking API error:', response.status);
      return createMockTracking(trackingNumber, carrier);
    }

    const data = await response.json();
    const trackingData = data.data?.[0] || data.data || data;
    
    const trackingInfo: TrackingInfo = {
      trackingNumber: trackingNumber,
      carrier: trackingData.carrier || carrier || 'Desconocido',
      status: translateStatus(trackingData.status || 'pending'),
      statusCode: trackingData.status || 'pending',
      estimatedDelivery: trackingData.estimated_delivery || null,
      currentLocation: trackingData.current_location || trackingData.origin?.city || 'En tránsito',
      lastUpdate: trackingData.last_update || new Date().toISOString(),
      events: (trackingData.checkpoints || trackingData.events || []).map((checkpoint: any) => ({
        date: checkpoint.date || new Date().toLocaleDateString('es-MX'),
        time: checkpoint.time || new Date().toLocaleTimeString('es-MX'),
        description: checkpoint.description || checkpoint.status || 'Actualización',
        location: checkpoint.location || checkpoint.city || 'México',
        status: translateStatus(checkpoint.status_code || checkpoint.status || '')
      }))
    };

    return trackingInfo;
  } catch (error) {
    console.error('Error fetching tracking info:', error);
    return createMockTracking(trackingNumber, carrier);
  }
}

function createMockTracking(trackingNumber: string, carrier?: string): TrackingInfo {
  return {
    trackingNumber,
    carrier: carrier || 'Carrier',
    status: 'En tránsito',
    statusCode: 'in_transit',
    estimatedDelivery: null,
    currentLocation: 'En camino',
    lastUpdate: new Date().toISOString(),
    events: [{
      date: new Date().toLocaleDateString('es-MX'),
      time: new Date().toLocaleTimeString('es-MX'),
      description: 'Paquete en tránsito',
      location: 'México',
      status: 'En tránsito'
    }]
  };
}

function translateStatus(status: string): string {
  const statusMap: Record<string, string> = {
    'pending': 'Pendiente',
    'in_transit': 'En tránsito',
    'out_for_delivery': 'En camino para entrega',
    'delivered': 'Entregado',
    'failed': 'Fallo en entrega',
    'returned': 'Devuelto',
    'cancelled': 'Cancelado',
    'exception': 'Excepción',
    'picked_up': 'Recolectado'
  };
  
  return statusMap[status?.toLowerCase()] || status || 'Desconocido';
}

async function saveTrackingToDatabase(orderId: string, label: ShippingLabel): Promise<void> {
  try {
    await db.update(orders)
      .set({
        updatedAt: new Date(),
        trackingNumber: label.trackingNumber,
        carrier: label.carrier,
        labelId: label.labelId,
        labelUrl: label.labelUrl,
        shippingService: label.service,
        // Costo de la guía en su propia columna: shippingCost es lo que pagó el cliente
        labelCost: label.cost,
        shippedAt: new Date(),
        status: 'shipped'
      } as any)
      .where(eq(orders.id, orderId));
    
    console.log('✅ Tracking guardado en BD:', { orderId, trackingNumber: label.trackingNumber });
  } catch (error) {
    console.error('❌ Error saving tracking to database:', error);
    throw error;
  }
}

async function getOrdersFromDatabase(
  userId?: string,
  clientId?: number,
  customerEmail?: string
) {
  try {
    let whereConditions = [];
    
    if (clientId) {
      whereConditions.push(eq(orders.clientId, clientId));
    }
    if (customerEmail) {
      // Sin distinguir mayúsculas: como invitada pudo escribir "Ana@Gmail.com".
      whereConditions.push(sql`lower(${orders.customerEmail}) = ${customerEmail.toLowerCase()}`);
    }
    
    if (whereConditions.length === 0) {
      console.warn('⚠️ No search criteria provided');
      return [];
    }
    
    const userOrders = await db
      .select()
      .from(orders)
      .where(whereConditions.length === 1 ? whereConditions[0] : and(...whereConditions))
      .orderBy(desc(orders.createdAt))
      .all();
    
    console.log(`📦 Found ${userOrders.length} orders`);
    
    const ordersWithItems = await Promise.all(
      userOrders.map(async (order) => {
        const items = await db
          .select()
          .from(order_items)
          .where(eq(order_items.orderId, order.id))
          .all();
        
        return { ...order, items };
      })
    );
    
    return ordersWithItems;
  } catch (error) {
    console.error('❌ Error getting orders from database:', error);
    throw error;
  }
}