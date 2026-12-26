// src/services/ticketGenerator.ts
//
// El ticket en PDF, para compartirlo, imprimirlo o guardarlo. Lo que dice lo
// decide utils/ticket; en pantalla lo enseña services/ticket-viewer.
import type { TDocumentDefinitions, Content } from 'pdfmake/interfaces';
import type { Ticket, Renglon } from '@/utils/ticket';

// pdfmake y sus fuentes pesan ~3.6 MB. Importados de forma normal, se
// descargaban y compilaban al abrir el checkout, la página de un pedido y la
// de compra terminada, aunque nadie fuera a imprimir nada. Por eso se sentían
// lentas.
//
// Ahora se cargan la primera vez que de verdad se va a generar un ticket, y
// se reutilizan después (la promesa se guarda, así que dos impresiones
// seguidas no vuelven a descargar nada).
let pdfMakePromesa: Promise<any> | null = null;

/**
 * Saca el diccionario de fuentes del módulo vfs_fonts.
 *
 * Ese módulo ha cambiado de forma entre versiones de pdfmake: unas exportan
 * { vfs }, otras { pdfMake: { vfs } }, y la 0.2.20 exporta el diccionario
 * pelado. Encima, al importarlo con import() dinámico, Vite lo envuelve en
 * { default }.
 *
 * En vez de adivinar cuál toca, se prueban las formas conocidas y se acepta
 * la primera que de verdad contenga una fuente. Validar en vez de suponer es
 * la diferencia entre enterarse aquí o enterarse con un ticket en blanco.
 */
const FUENTES_REQUERIDAS = [
  'Roboto-Regular.ttf',
  'Roboto-Medium.ttf',
  'Roboto-Italic.ttf',
  'Roboto-MediumItalic.ttf',
] as const;

function resolverFuentes(mod: any): Record<string, string> | null {
  const candidatos = [
    mod?.vfs,
    mod?.default?.vfs,
    mod?.pdfMake?.vfs,
    mod?.default?.pdfMake?.vfs,
    mod?.default,
    mod,
  ];

  for (const c of candidatos) {
    if (
      c
      && typeof c === 'object'
      // Las cuatro, no solo una: el ticket usa normal, negrita (Medium) y
      // cursiva. Si faltara una sola, el error aparecería hasta la hora de
      // imprimir, y para entonces ya es tarde (ver aBlob).
      && FUENTES_REQUERIDAS.every(f => typeof c[f] === 'string')
    ) {
      return c;
    }
  }
  return null;
}

/**
 * El PDF como archivo, avisando si algo sale mal.
 *
 * pdfmake arma el documento dentro de un `.then()`, así que un fallo ahí —una
 * fuente que falta— sale como rechazo de promesa sin manejar: getBlob() no lanza
 * nada y nunca llama de vuelta. Por eso se escuchan los rechazos mientras se
 * genera y hay un plazo máximo: quien llame se entera siempre.
 */
const TIEMPO_MAXIMO_PDF = 20_000;

const aBlob = (pdfDoc: any) => new Promise<Blob>((resolver, rechazar) => {
  const terminar = (hacer: () => void) => {
    clearTimeout(plazo);
    window.removeEventListener('unhandledrejection', alRechazar);
    hacer();
  };
  const fallar = (motivo: unknown) =>
    terminar(() => rechazar(motivo instanceof Error ? motivo : new Error(String(motivo))));
  const alRechazar = (ev: PromiseRejectionEvent) => fallar(ev.reason);
  const plazo = setTimeout(() => fallar(new Error('El ticket tardó demasiado en generarse.')), TIEMPO_MAXIMO_PDF);

  window.addEventListener('unhandledrejection', alRechazar);
  try {
    pdfDoc.getBlob((blob: Blob) => terminar(() => resolver(blob)));
  } catch (e) {
    fallar(e);
  }
});

function cargarPdfMake(): Promise<any> {
  if (!pdfMakePromesa) {
    pdfMakePromesa = (async () => {
      // El orden importa. El archivo de fuentes de pdfmake termina así:
      //
      //   if (_global.pdfMake && _global.pdfMake.addVirtualFileSystem) {
      //     _global.pdfMake.addVirtualFileSystem(vfs);
      //   }
      //   if (typeof module !== 'undefined') { module.exports = vfs; }
      //
      // O sea: se registra SOLO si pdfMake ya existe cuando él se evalúa.
      // Cargarlos con Promise.all los ponía a competir: cuando las fuentes
      // ganaban, esa rama no corría y el ticket salía en blanco con
      // "File 'Roboto-Medium.ttf' not found in virtual file system". Por eso
      // fallaba en una máquina y en otra no. Primero pdfmake, luego fuentes.
      // El `any` no es pereza: @types/pdfmake va por detrás del paquete real y
      // no declara addVirtualFileSystem, que es justamente la API que hace
      // falta aquí. Tipado estricto, esta línea no compila.
      const { default: pdfMake } = (await import('pdfmake/build/pdfmake')) as { default: any };
      const modFuentes: any = await import('pdfmake/build/vfs_fonts');

      const vfs = resolverFuentes(modFuentes);
      if (!vfs) {
        throw new Error(
          'No se encontraron las fuentes de pdfmake. Puede que vfs_fonts haya '
          + 'cambiado de formato al actualizar la dependencia.',
        );
      }

      // addVirtualFileSystem es la forma soportada y no depende del orden de
      // carga. Se asigna .vfs solo si esta versión no la tiene.
      if (typeof pdfMake.addVirtualFileSystem === 'function') {
        pdfMake.addVirtualFileSystem(vfs);
      } else {
        pdfMake.vfs = vfs;
      }

      return pdfMake;
    })().catch(err => {
      // Si falla, no dejar la promesa rota en caché: el siguiente intento
      // vuelve a probar.
      pdfMakePromesa = null;
      throw err;
    });
  }
  return pdfMakePromesa;
}

/**
 * Adelanta la descarga de pdfmake sin bloquear nada. Se llama cuando ya se
 * ve venir una impresión (por ejemplo al abrir el checkout), para que al
 * picar "Imprimir ticket" el PDF salga de inmediato.
 */
export const precargarTicket = (): void => {
  cargarPdfMake().catch(() => { /* es solo un adelanto, si falla no pasa nada */ });
};

/** pdfmake solo acepta PNG y JPG: el logo se pasa por un canvas. */
const cargarLogo = (url: string) => new Promise<string>((resolver, rechazar) => {
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return rechazar(new Error('Sin canvas para el logo'));
    ctx.drawImage(img, 0, 0);
    resolver(canvas.toDataURL('image/png'));
  };
  img.onerror = () => rechazar(new Error('No cargó el logo'));
  img.src = url;
});

export const LOGO_DEL_TICKET = '/assets/Broquelizate-logos/logo-relleno-negro.png';

/** Ancho del rollo de 80 mm, en puntos, y el margen que se le deja a los lados. */
const ANCHO = 226.77;
const MARGEN = 10;

const linea = (punteada: boolean, margen: [number, number, number, number]): Content => ({
  canvas: [{
    type: 'line', x1: 0, y1: 5, x2: ANCHO - MARGEN * 2, y2: 5, lineWidth: 1,
    ...(punteada ? { dash: { length: 2 }, lineColor: '#555555' } : { lineColor: '#000000' }),
  }],
  margin: margen,
});

const ESTILO_DEL_RENGLON: Record<Renglon['tipo'], [etiqueta: string, importe: string]> = {
  normal: ['totalLabel', 'totalAmount'],
  descuento: ['totalLabel', 'discountAmount'],
  extra: ['totalLabel', 'addedAmount'],
  detalle: ['addedDescription', 'addedItemAmount'],
  total: ['finalTotalLabel', 'finalTotalAmount'],
  pago: ['paymentMethodLabel', 'paymentMethodAmount'],
  cambio: ['finalTotalLabel', 'finalTotalAmount'],
};

function documento(t: Ticket, logo: string | null): TDocumentDefinitions {
  const content: Content[] = [
    ...(logo ? [{ image: logo, width: 70, alignment: 'center', margin: [0, 0, 0, 8] } as Content] : []),
    { text: `RECIBO #${t.folio}`, style: 'receiptNumber', alignment: 'center', margin: [0, 0, 0, 12] },
    {
      stack: [
        { text: t.tienda.nombre, style: 'storeName' },
        { text: t.tienda.direccion, style: 'storeInfo' },
        { text: t.tienda.telefono, style: 'storeInfo' },
      ],
      alignment: 'center',
      margin: [0, 0, 0, 12],
    },
    // A la izquierda y no centrado como la tienda: así se lee como "este ticket
    // es de esta persona" y no como más información del negocio.
    ...(t.cliente
      ? [{
          stack: [
            { text: t.cliente.nombre, style: 'clientName' },
            ...t.cliente.lineas.map(l => ({ text: l, style: 'clientInfo' })),
          ],
          margin: [0, 0, 0, 12],
        } as Content]
      : []),
    { text: t.resumen, style: 'itemCount', margin: [0, 0, 0, 8] },
    linea(false, [0, 4, 0, 8]),
    {
      layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingTop: () => 6, paddingBottom: () => 6 },
      table: {
        widths: ['*', 'auto'],
        body: t.productos.flatMap(p => [
          [
            { text: [{ text: `${p.cantidad}x `, style: 'quantity' }, { text: p.nombre, style: 'productName' }] },
            { text: p.importe, style: 'price', alignment: 'right' },
          ],
          ...(p.grabado === null
            ? []
            : [[{
                text: [
                  { text: '  GRABADO LÁSER', style: 'engravingLabel' },
                  ...(p.grabado ? [{ text: `: ${p.grabado}`, style: 'engravingNotes' }] : []),
                ],
                colSpan: 2,
              }, '']]),
        ]) as any,
      },
    },
    linea(true, [0, 4, 0, 8]),
    {
      layout: 'noBorders',
      table: {
        widths: ['*', 'auto'],
        body: t.totales.map(r => {
          const [etiqueta, importe] = ESTILO_DEL_RENGLON[r.tipo];
          const margin = r.tipo === 'detalle' ? [0, -2, 0, 0] : r.tipo === 'total' ? [0, 4, 0, 0] : undefined;
          return [
            { text: r.tipo === 'detalle' ? r.etiqueta : `${r.etiqueta}:`, style: etiqueta, alignment: 'right', margin, ...(r.importe ? {} : { colSpan: 2 }) },
            r.importe ? { text: r.importe, style: importe, alignment: 'right', margin } : '',
          ];
        }) as any,
      },
    },
  ];

  if (t.grabados.length) {
    content.push(
      linea(true, [0, 10, 0, 8]),
      { text: 'GRABADO LÁSER', style: 'engravingSectionTitle', alignment: 'center', margin: [0, 0, 0, 6] },
      { text: `${t.grabados.length} producto(s) con grabado personalizado`, style: 'engravingSectionSub', alignment: 'center', margin: [0, 0, 0, 6] },
      ...t.grabados.map((g, i) => ({
        stack: [
          { text: `${i + 1}. ${g.titulo}`, style: 'engravingProductName', margin: [0, 4, 0, 2] },
          ...(g.nota ? [{ text: `   Nota: "${g.nota}"`, style: 'engravingNotes', margin: [0, 0, 0, 2] }] : []),
        ],
      }) as Content),
    );
  }

  if (t.observaciones) {
    content.push(
      linea(true, [0, 10, 0, 8]),
      { text: 'OBSERVACIONES', style: 'observationsLabel', alignment: 'center', margin: [0, 0, 0, 4] },
      { text: t.observaciones, style: 'observationsText', alignment: 'left', margin: [0, 0, 0, 10] },
    );
  }

  content.push(
    { text: '¡Gracias por tu compra!', style: 'footer', alignment: 'center', margin: [0, 20, 0, 2] },
    { text: t.fecha, style: 'footerDate', alignment: 'center' },
  );

  return {
    pageSize: { width: ANCHO, height: 'auto' },
    pageMargins: [MARGEN, MARGEN, MARGEN, MARGEN],
    info: { title: `Ticket ${t.folio}` },
    content,
    styles: {
      receiptNumber: { fontSize: 10, bold: true },
      storeName: { fontSize: 10, bold: true, alignment: 'center' },
      storeInfo: { fontSize: 9, color: '#000', alignment: 'center' },
      clientName: { fontSize: 11, bold: true },
      clientInfo: { fontSize: 9, color: '#000' },
      itemCount: { fontSize: 10, bold: true },
      quantity: { fontSize: 10, color: '#000' },
      productName: { fontSize: 10, bold: true },
      price: { fontSize: 10, bold: true },
      engravingLabel: { fontSize: 8, bold: true, color: '#B45309' },
      engravingNotes: { fontSize: 8, italics: true, color: '#92400E' },
      engravingSectionTitle: { fontSize: 10, bold: true, color: '#B45309' },
      engravingSectionSub: { fontSize: 8, color: '#92400E' },
      engravingProductName: { fontSize: 9, bold: true, color: '#000' },
      totalLabel: { fontSize: 10, bold: false },
      totalAmount: { fontSize: 10, bold: true },
      discountAmount: { fontSize: 10, bold: true, color: 'green' },
      addedAmount: { fontSize: 10, bold: true, color: 'red' },
      finalTotalLabel: { fontSize: 12, bold: true },
      finalTotalAmount: { fontSize: 12, bold: true },
      paymentMethodLabel: { fontSize: 9, color: '#000' },
      paymentMethodAmount: { fontSize: 9, color: '#000' },
      addedDescription: { fontSize: 8, italics: true, color: '#333333' },
      addedItemAmount: { fontSize: 8, color: '#333333' },
      observationsLabel: { fontSize: 10, bold: true, italics: true },
      observationsText: { fontSize: 9, color: '#000' },
      footer: { fontSize: 10, italics: true },
      footerDate: { fontSize: 8, color: '#000' },
    },
    defaultStyle: { font: 'Roboto', fontSize: 10, color: '#000' },
  };
}

/** El ticket como archivo PDF, listo para compartir, imprimir o guardar. */
export async function crearPdfDelTicket(t: Ticket): Promise<File> {
  const [pdfMake, logo] = await Promise.all([
    cargarPdfMake(),
    // El logo es adorno; el ticket es el comprobante. Si no carga, sale sin él.
    cargarLogo(LOGO_DEL_TICKET).catch(() => null),
  ]);
  const blob = await aBlob(pdfMake.createPdf(documento(t, logo)));
  const nombre = `Ticket ${t.folio}`.replace(/[^\p{L}\p{N} ._-]/gu, '');
  return new File([blob], `${nombre}.pdf`, { type: 'application/pdf' });
}
