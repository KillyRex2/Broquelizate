// src/utils/seo.ts
//
// Direcciones, textos y datos estructurados para buscadores.
import { STORE_PHONE_DISPLAY, STORE_PICKUP } from './store';

export const SITE_URL = 'https://broquelizate.com';

/** La dirección oficial de una página: una sola por contenido, sin utm ni fbclid. */
export const urlCanonica = (ruta: string): string => {
  const url = new URL(ruta, SITE_URL);
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
  return url.href;
};

/** Google corta la descripción cerca de los 155 caracteres: se corta antes, en una palabra. */
export function descripcionCorta(texto: string, max = 155): string {
  const limpio = texto.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (limpio.length <= max) return limpio;
  const corte = limpio.slice(0, max - 1);
  return `${corte.slice(0, Math.max(corte.lastIndexOf(' '), max / 2)).replace(/[\s,.;:]+$/, '')}…`;
}

// ── Catálogo ─────────────────────────────────────────────────

/** Filtros que por sí solos son una página que la gente busca ("piercings para hélix"). */
const CON_PAGINA_PROPIA = ['type', 'piercing', 'category', 'engraving'];

export interface SeoDelCatalogo {
  title: string;
  heading: string | null;
  description: string;
  canonical: string;
  noindex: boolean;
}

/**
 * Qué decirle al buscador de cada combinación de filtros.
 *
 * Con siete filtros hay miles de direcciones con las mismas piezas en otro orden.
 * Se indexan el catálogo, sus páginas y cada filtro por separado; las búsquedas y
 * las combinaciones quedan fuera, aunque sí se siguen sus enlaces.
 */
export function seoDelCatalogo(params: URLSearchParams): SeoDelCatalogo {
  const activos = [...new Set(params.keys())].filter(k => {
    const v = params.get(k);
    return v && v !== 'all' && ['category', 'type', 'piercing', 'maxPrice', 'search', 'engraving', 'sort'].includes(k);
  });
  const pagina = Math.max(1, Math.floor(Number(params.get('page')) || 1));
  const [clave] = activos;
  const valor = clave ? params.get(clave)! : '';
  const propia = activos.length === 1 && CON_PAGINA_PROPIA.includes(clave!) && !valor.includes(',');

  const ruta = new URLSearchParams();
  if (propia) ruta.set(clave!, valor);
  if (pagina > 1) ruta.set('page', String(pagina));
  const canonical = `/products${ruta.size ? `?${ruta}` : ''}`;
  const sufijo = pagina > 1 ? ` · Página ${pagina}` : '';
  const comun = { canonical, noindex: activos.length > 0 && !propia };

  if (propia) {
    const heading =
      clave === 'piercing' ? `Piercings para ${valor.toLowerCase()}`
      : clave === 'engraving' ? 'Joyería personalizada'
      : clave === 'category' ? `Joyería en ${valor.toLowerCase()}`
      : valor;
    return {
      ...comun,
      heading,
      title: `${heading}${sufijo} | Broquelizate`,
      description: clave === 'engraving'
        ? 'Joyería personalizada con nombres, fechas o imágenes grabadas. Diséñala en línea y te la enviamos a todo México, o recógela en Gómez Palacio.'
        : `${heading}: piezas disponibles con precio y existencias al día. Envíos a todo México o recoge en nuestra tienda en Gómez Palacio.`,
    };
  }
  return {
    ...comun,
    heading: null,
    title: `Catálogo de joyería y piercings${sufijo} | Broquelizate`,
    description: 'Anillos, broqueles, cadenas, pulseras y piercings en titanio, acero, plata y oro. Envíos a todo México o recoge en nuestra tienda en Gómez Palacio.',
  };
}

// ── Datos estructurados ──────────────────────────────────────

/** La tienda física: es lo que alimenta la ficha de negocio en Google. */
export const datosDeLaTienda = () => ({
  '@context': 'https://schema.org',
  '@type': 'JewelryStore',
  '@id': `${SITE_URL}/#tienda`,
  name: STORE_PICKUP.name,
  url: SITE_URL,
  image: `${SITE_URL}/assets/compartir.png`,
  telephone: STORE_PHONE_DISPLAY,
  priceRange: '$$',
  address: {
    '@type': 'PostalAddress',
    streetAddress: `${STORE_PICKUP.street}, ${STORE_PICKUP.neighborhood}`,
    addressLocality: STORE_PICKUP.city,
    addressRegion: STORE_PICKUP.state,
    postalCode: STORE_PICKUP.postalCode,
    addressCountry: 'MX',
  },
  openingHoursSpecification: [
    { '@type': 'OpeningHoursSpecification', dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], opens: '11:00', closes: '16:30' },
    { '@type': 'OpeningHoursSpecification', dayOfWeek: 'Saturday', opens: '12:00', closes: '18:00' },
  ],
});

export interface ProductoParaBuscador {
  slug: string;
  name: string;
  description: string;
  material: string;
  images: string[];
  /** Todos los precios que puede tener: uno, o el de cada variante. */
  precios: number[];
  disponible: boolean;
}

/** El producto con precio y existencias: es lo que Google enseña bajo el enlace. */
export function datosDelProducto(p: ProductoParaBuscador) {
  const url = urlCanonica(`/products/${encodeURIComponent(p.slug)}`);
  const precios = p.precios.filter(n => n > 0);
  const min = Math.min(...precios), max = Math.max(...precios);
  const disponibilidad = `https://schema.org/${p.disponible ? 'InStock' : 'OutOfStock'}`;
  const comun = { priceCurrency: 'MXN', availability: disponibilidad, url, seller: { '@id': `${SITE_URL}/#tienda` } };

  return [
    {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: p.name,
      description: descripcionCorta(p.description || p.name, 5000),
      image: p.images.map(i => new URL(i, SITE_URL).href),
      material: p.material || undefined,
      brand: { '@type': 'Brand', name: 'Broquelizate' },
      offers: !precios.length ? undefined
        : min === max ? { '@type': 'Offer', price: min.toFixed(2), itemCondition: 'https://schema.org/NewCondition', ...comun }
        : { '@type': 'AggregateOffer', lowPrice: min.toFixed(2), highPrice: max.toFixed(2), offerCount: precios.length, ...comun },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Inicio', item: SITE_URL },
        { '@type': 'ListItem', position: 2, name: 'Productos', item: `${SITE_URL}/products` },
        { '@type': 'ListItem', position: 3, name: p.name, item: url },
      ],
    },
  ];
}

// ── Mapa del sitio ───────────────────────────────────────────

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const sitemap = (rutas: string[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
    [...new Set(rutas)].map(r => `  <url><loc>${xml(urlCanonica(r))}</loc></url>`).join('\n')
  }\n</urlset>\n`;
