// src/services/ticket-viewer.ts
//
// El ticket en pantalla, con botones para compartirlo, imprimirlo o guardarlo.
//
// ── Por qué no se abre en otra pestaña ──
//
// Así era, y en el iPhone no salía nunca. Safari solo deja abrir una pestaña en
// el instante del toque, y aquí se abría después de bajar el logo y armar el PDF:
// la bloqueaba, y el aviso de error se perdía porque la página ya había cambiado.
//
// Ahora el ticket se dibuja aquí mismo, al momento, y el PDF se arma mientras
// tanto. Para cuando se toca un botón el archivo ya existe, así que compartir,
// imprimir o guardar sí pasan en el instante del toque.
//
// El <style> viaja dentro del <dialog>, igual que en utils/alerts: con View
// Transitions los estilos de la página se reemplazan al navegar.
import { armarTicket, type DatosDelTicket, type Ticket } from '@/utils/ticket';
import { crearPdfDelTicket, LOGO_DEL_TICKET } from './ticketGenerator';

interface Opciones {
  titulo?: string;
  mensaje?: string;
  /** Pone la palomita verde: el ticket sale de una venta recién hecha. */
  exito?: boolean;
  textoCerrar?: string;
  /**
   * Después de imprimir en computadora, cerrar solo. En el mostrador el papel es
   * el último paso; así la caja queda libre sin un clic más.
   */
  cerrarAlImprimir?: boolean;
  alCerrar?: () => void;
}

type Hijo = Node | string | null | false;

/** Con textContent y nunca innerHTML: nombres, notas y descripciones los escribe la gente. */
function el(etiqueta: string, clase = '', ...hijos: Hijo[]): HTMLElement {
  const e = document.createElement(etiqueta);
  if (clase) e.className = clase;
  e.append(...hijos.filter((h): h is Node | string => !!h));
  return e;
}

function papel(t: Ticket): HTMLElement {
  const logo = document.createElement('img');
  logo.src = LOGO_DEL_TICKET;
  logo.alt = t.tienda.nombre;
  logo.className = 'tk-logo';
  logo.onerror = () => logo.remove();

  return el('article', 'tk-papel',
    logo,
    el('p', 'tk-folio', `RECIBO #${t.folio}`),
    el('div', 'tk-tienda', el('strong', '', t.tienda.nombre), el('span', '', t.tienda.direccion), el('span', '', t.tienda.telefono)),
    t.cliente && el('div', 'tk-cliente', el('strong', '', t.cliente.nombre), ...t.cliente.lineas.map(l => el('span', '', l))),
    el('p', 'tk-resumen', t.resumen),
    el('ul', 'tk-productos', ...t.productos.map(p => el('li', '',
      el('span', '', el('span', 'tk-cantidad', `${p.cantidad}x `), p.nombre,
        p.grabado !== null && el('em', 'tk-grabado', p.grabado ? `Grabado láser: ${p.grabado}` : 'Grabado láser')),
      el('b', '', p.importe),
    ))),
    el('dl', 'tk-totales', ...t.totales.map(r => el('div', `tk-${r.tipo}`,
      el('dt', '', r.tipo === 'detalle' ? r.etiqueta : `${r.etiqueta}:`), r.importe && el('dd', '', r.importe)))),
    !!t.observaciones && el('div', 'tk-notas', el('strong', '', 'Observaciones'), el('p', '', t.observaciones)),
    el('p', 'tk-gracias', '¡Gracias por tu compra!'),
    el('p', 'tk-fecha', t.fecha),
  );
}

const TRAZOS = {
  compartir: 'M12 15V3m0 0L8 7m4-4l4 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7',
  imprimir: 'M7 8V3h10v5M7 17H5a2 2 0 01-2-2v-5a2 2 0 012-2h14a2 2 0 012 2v5a2 2 0 01-2 2h-2M7 14h10v7H7z',
  descargar: 'M12 3v12m0 0l-4-4m4 4l4-4M4 21h16',
};

function boton(clase: string, icono: keyof typeof TRAZOS | null, texto: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `tk-btn ${clase}`;
  if (icono) {
    b.innerHTML = `<svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d="${TRAZOS[icono]}"/></svg>`;
  }
  b.append(el('span', '', texto));
  return b;
}

const esTactil = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches;

/** Enseña el ticket. Se llama en cuanto hay datos; no hace falta esperar nada. */
export function verTicket(datos: DatosDelTicket, opciones: Opciones = {}): void {
  document.querySelector('dialog.tk')?.remove();

  const { titulo = 'Ticket', mensaje = '', exito = false, textoCerrar = 'Cerrar' } = opciones;
  const ticket = armarTicket(datos);
  const tactil = esTactil();

  const compartir = boton('tk-principal', 'compartir', 'Compartir');
  const imprimir = boton(tactil ? '' : 'tk-principal', 'imprimir', 'Imprimir');
  const descargar = boton('', 'descargar', tactil ? 'Guardar' : 'Descargar PDF');
  const cerrarBtn = boton('tk-cerrar', null, textoCerrar);
  const aviso = el('p', 'tk-aviso');
  aviso.setAttribute('role', 'status');
  // En computadora se imprime; "compartir" ahí solo estorba.
  compartir.hidden = !tactil;

  const encabezado = el('header', 'tk-encabezado',
    exito && el('span', 'tk-palomita', '✓'),
    el('div', '', el('h2', '', titulo), !!mensaje && el('p', '', mensaje)));

  const dialogo = document.createElement('dialog');
  dialogo.className = 'tk';
  dialogo.setAttribute('aria-label', titulo);
  const estilo = document.createElement('style');
  estilo.textContent = ESTILO;
  dialogo.append(estilo, el('div', 'tk-caja',
    encabezado,
    el('div', 'tk-rollo', papel(ticket)),
    el('footer', 'tk-pie', aviso, el('div', 'tk-acciones', compartir, imprimir, descargar), cerrarBtn)));

  let pdf: { archivo: File; url: string } | null = null;

  const cerrar = () => {
    if (!dialogo.isConnected) return;
    dialogo.close();
    dialogo.remove();
    // La pestaña que se haya abierto para imprimir todavía lo está leyendo.
    const url = pdf?.url;
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60_000);
    opciones.alCerrar?.();
  };

  const guardar = () => {
    if (!pdf) return;
    const a = document.createElement('a');
    a.href = pdf.url;
    a.download = pdf.archivo.name;
    dialogo.append(a);
    a.click();
    a.remove();
  };

  compartir.onclick = async () => {
    if (!pdf) return;
    try {
      // Solo el archivo: con texto al lado, WhatsApp manda el texto y pierde el PDF.
      await navigator.share({ files: [pdf.archivo] });
    } catch (e) {
      // Cerrar el menú sin elegir nada no es un error.
      if ((e as DOMException)?.name !== 'AbortError') guardar();
    }
  };

  imprimir.onclick = () => {
    // En el teléfono se imprime esta pantalla: @media print deja solo el papel.
    // En computadora, el PDF: trae el ancho exacto del rollo de 80 mm.
    if (tactil || !pdf) return window.print();
    if (!window.open(pdf.url, '_blank')) return guardar();
    if (opciones.cerrarAlImprimir) cerrar();
  };

  descargar.onclick = guardar;
  cerrarBtn.onclick = cerrar;
  dialogo.addEventListener('cancel', e => { e.preventDefault(); cerrar(); });

  const necesitanPdf = tactil ? [compartir, descargar] : [imprimir, descargar];
  necesitanPdf.forEach(b => { b.disabled = true; });
  aviso.textContent = 'Preparando el archivo…';

  document.body.append(dialogo);
  dialogo.showModal();
  dialogo.querySelector('.tk-rollo')?.scrollTo(0, 0);

  crearPdfDelTicket(ticket)
    .then(archivo => {
      pdf = { archivo, url: URL.createObjectURL(archivo) };
      necesitanPdf.forEach(b => { b.disabled = false; });
      aviso.textContent = '';
      // Navegadores sin menú de compartir archivos (el de Instagram, por ejemplo).
      if (tactil && !navigator.canShare?.({ files: [archivo] })) {
        compartir.hidden = true;
        descargar.classList.add('tk-principal');
      }
      if (!tactil && dialogo.isConnected) imprimir.focus();
    })
    .catch(e => {
      console.error('No se pudo armar el PDF del ticket:', e);
      // El ticket ya está a la vista: se puede imprimir o tomarle captura.
      compartir.hidden = descargar.hidden = true;
      imprimir.disabled = false;
      imprimir.classList.add('tk-principal');
      aviso.textContent = 'No se pudo crear el archivo PDF, pero el ticket sí se puede imprimir desde aquí.';
    });
}

const ESTILO = `
.tk { position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; padding: 16px; border: 0; background: transparent; box-sizing: border-box; font-family: Inter, system-ui, sans-serif; }
.tk[open] { display: flex; align-items: center; justify-content: center; }
.tk::backdrop { background: rgba(0, 0, 0, 0.8); }
.tk *, .tk *::before { box-sizing: border-box; }
.tk p, .tk h2, .tk ul, .tk dl, .tk dd { margin: 0; padding: 0; }
.tk [hidden] { display: none !important; }

.tk-caja { display: flex; flex-direction: column; width: 100%; max-width: 420px; max-height: 100%; overflow: hidden; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 22px; background: #0f0f10; color: #fff; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.6); }
.tk-encabezado { display: flex; align-items: center; gap: 12px; padding: 16px 18px; flex-shrink: 0; }
.tk-encabezado h2 { font-size: 1.1rem; font-weight: 700; line-height: 1.25; color: #fff; }
.tk-encabezado p { margin-top: 2px; font-size: 0.85rem; line-height: 1.35; color: rgba(255, 255, 255, 0.62); overflow-wrap: anywhere; }
.tk-palomita { display: grid; place-items: center; width: 40px; height: 40px; flex-shrink: 0; border-radius: 50%; background: rgba(34, 197, 94, 0.16); color: #4ade80; font-size: 1.2rem; font-weight: 800; }

.tk-rollo { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; padding: 14px; background: #26262a; }
.tk-papel { width: 100%; max-width: 310px; margin: 0 auto; padding: 20px 18px 22px; background: #fff; color: #111; font-size: 0.82rem; line-height: 1.45; border-radius: 4px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.tk-logo { display: block; width: 104px; height: auto; margin: 0 auto 8px; }
.tk-folio { text-align: center; font-weight: 700; margin-bottom: 12px !important; }
.tk-tienda { text-align: center; font-size: 0.76rem; margin-bottom: 14px; }
.tk-tienda > *, .tk-cliente > * { display: block; }
.tk-tienda strong { font-size: 0.86rem; }
.tk-cliente { margin-bottom: 14px; }
.tk-cliente strong { font-size: 0.92rem; }
.tk-resumen { font-weight: 700; padding-bottom: 8px !important; border-bottom: 1.5px solid #111; }
.tk-productos { list-style: none; padding: 6px 0 !important; }
.tk-productos li { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; font-weight: 600; }
.tk-productos b { flex-shrink: 0; white-space: nowrap; }
.tk-cantidad { font-weight: 400; }
.tk-grabado { display: block; font-size: 0.72rem; font-weight: 400; color: #92400e; }
.tk-totales { padding-top: 10px !important; border-top: 1.5px dashed #777; }
.tk-totales > div { display: flex; justify-content: flex-end; gap: 14px; padding: 2px 0; }
.tk-totales dt { flex: 1; text-align: right; }
.tk-totales dd { min-width: 84px; text-align: right; font-weight: 700; white-space: nowrap; }
.tk-totales .tk-detalle { font-size: 0.72rem; font-style: italic; color: #444; padding-top: 0; }
.tk-totales .tk-detalle dd { font-weight: 400; font-style: normal; }
.tk-totales .tk-descuento dd { color: #15803d; }
.tk-totales .tk-pago { font-size: 0.76rem; }
.tk-totales .tk-pago dd { font-weight: 400; }
.tk-totales .tk-total { margin-top: 6px; padding-top: 8px; border-top: 1px solid #bbb; }
.tk-totales .tk-total, .tk-totales .tk-cambio { font-size: 1.02rem; font-weight: 800; }
.tk-totales .tk-total dd, .tk-totales .tk-cambio dd { font-weight: 800; }
.tk-notas { margin-top: 14px; padding-top: 10px; border-top: 1.5px dashed #777; font-size: 0.78rem; white-space: pre-line; }
.tk-gracias { margin-top: 20px !important; text-align: center; font-style: italic; }
.tk-fecha { text-align: center; font-size: 0.72rem; color: #444; }

.tk-pie { flex-shrink: 0; padding: 12px 14px 14px; border-top: 1px solid rgba(255, 255, 255, 0.08); }
.tk-aviso { font-size: 0.8rem; text-align: center; color: rgba(255, 255, 255, 0.65); }
.tk-aviso:not(:empty) { padding-bottom: 10px !important; }
.tk-acciones { display: flex; flex-wrap: wrap; gap: 8px; }
.tk-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; flex: 1 1 0; min-height: 48px; padding: 0 12px; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 13px; background: rgba(255, 255, 255, 0.08); color: #fff; font: inherit; font-size: 0.94rem; font-weight: 600; white-space: nowrap; cursor: pointer; }
.tk-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.14); }
.tk-btn:disabled { opacity: 0.5; cursor: progress; }
.tk-btn:focus-visible { outline: 2px solid #fde68a; outline-offset: 2px; }
.tk-principal { order: -1; flex-basis: 100%; border: 0; background: linear-gradient(135deg, #facc15, #eab308); color: #1a1405; font-weight: 700; }
.tk-principal:hover:not(:disabled) { background: linear-gradient(135deg, #fde047, #facc15); }
.tk-cerrar { width: 100%; margin-top: 8px; background: transparent; border-color: transparent; color: rgba(255, 255, 255, 0.75); }

@media (max-width: 640px) {
  .tk { padding: 0; }
  .tk[open] { align-items: flex-end; }
  .tk-caja { max-width: none; max-height: 96%; border-width: 1px 0 0; border-radius: 22px 22px 0 0; }
  .tk-pie { padding-bottom: max(14px, env(safe-area-inset-bottom)); }
}

@media print {
  html, body { height: auto !important; min-height: 0 !important; overflow: visible !important; background: #fff !important; }
  body > *:not(.tk) { display: none !important; }
  .tk[open] { position: static; display: block; height: auto; padding: 0; }
  .tk::backdrop, .tk-encabezado, .tk-pie { display: none !important; }
  .tk-caja, .tk-rollo { display: block; max-width: none; max-height: none; overflow: visible; border: 0; padding: 0; background: none; box-shadow: none; }
  .tk-papel { width: 72mm; max-width: none; margin: 0; padding: 0; box-shadow: none; }
  @page { margin: 5mm; }
}
`;
