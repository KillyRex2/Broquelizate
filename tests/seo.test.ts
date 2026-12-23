import { describe, expect, it } from 'vitest';
import { datosDeLaTienda, datosDelProducto, descripcionCorta, seoDelCatalogo, sitemap, urlCanonica } from '@/utils/seo';

const catalogo = (q: string) => seoDelCatalogo(new URLSearchParams(q));

describe('dirección canónica', () => {
  it.each([
    ['/', 'https://broquelizate.com/'],
    ['/contact/', 'https://broquelizate.com/contact'],
    ['/products?type=Anillos', 'https://broquelizate.com/products?type=Anillos'],
  ])('%s → %s', (ruta, url) => expect(urlCanonica(ruta)).toBe(url));
});

describe('qué páginas del catálogo se indexan', () => {
  it('el catálogo y sus páginas', () => {
    expect(catalogo('')).toMatchObject({ canonical: '/products', noindex: false, heading: null });
    expect(catalogo('page=3')).toMatchObject({ canonical: '/products?page=3', noindex: false });
    expect(catalogo('page=3').title).toContain('Página 3');
  });

  it('cada filtro por separado tiene título propio', () => {
    expect(catalogo('piercing=Hélix')).toMatchObject({ heading: 'Piercings para hélix', noindex: false });
    expect(catalogo('type=Anillos').title).toBe('Anillos | Broquelizate');
    expect(catalogo('category=Titanio').heading).toBe('Joyería en titanio');
    expect(catalogo('engraving=true').heading).toBe('Joyería personalizada');
  });

  it.each(['search=aro', 'type=Anillos&category=Plata', 'piercing=Rook,Daith', 'maxPrice=300', 'sort=price-asc'])(
    '%s no se indexa', q => expect(catalogo(q).noindex).toBe(true));

  it('lo que agregan los anuncios no cambia la página', () => {
    expect(catalogo('type=Anillos&utm_source=ig&fbclid=x')).toMatchObject({ canonical: '/products?type=Anillos', noindex: false });
    expect(catalogo('type=all&piercing=')).toMatchObject({ canonical: '/products', noindex: false });
    expect(catalogo('page=-4').canonical).toBe('/products');
  });
});

describe('descripción', () => {
  it('se corta en una palabra y sin etiquetas', () => {
    const corta = descripcionCorta(`<p>${'Arracada de titanio '.repeat(20)}</p>`);
    expect(corta.length).toBeLessThanOrEqual(155);
    expect(corta).toMatch(/^Arracada de titanio.*(Arracada|de|titanio)…$/);
    expect(descripcionCorta('  Corta \n y ya ')).toBe('Corta y ya');
  });
});

describe('datos del producto', () => {
  const base = { slug: 'aro_1', name: 'Aro', description: '', material: 'Titanio', images: ['/a.jpg', 'https://x.co/b.jpg'], disponible: true };

  it('un precio', () => {
    const [p] = datosDelProducto({ ...base, precios: [250] }) as any[];
    expect(p.offers).toMatchObject({ '@type': 'Offer', price: '250.00', priceCurrency: 'MXN', availability: 'https://schema.org/InStock' });
    expect(p.image).toEqual(['https://broquelizate.com/a.jpg', 'https://x.co/b.jpg']);
    expect(p.description).toBe('Aro');
  });

  it('variantes con distinto precio, y agotado', () => {
    const [p] = datosDelProducto({ ...base, precios: [300, 250, 400], disponible: false }) as any[];
    expect(p.offers).toMatchObject({ '@type': 'AggregateOffer', lowPrice: '250.00', highPrice: '400.00', offerCount: 3, availability: 'https://schema.org/OutOfStock' });
  });

  it('sin precio no inventa una oferta', () => {
    expect((datosDelProducto({ ...base, precios: [] })[0] as any).offers).toBeUndefined();
  });

  it('nunca lleva el costo', () => {
    expect(JSON.stringify(datosDelProducto({ ...base, precios: [250], cost: 99 } as any))).not.toContain('99');
  });
});

it('la tienda lleva dirección, teléfono y horario', () => {
  expect(datosDeLaTienda()).toMatchObject({ '@type': 'JewelryStore', address: { addressLocality: 'Gómez Palacio' } });
});

it('el mapa del sitio no repite y escapa', () => {
  const xml = sitemap(['/', '/products?type=Oro%20%26%20Plata&x=1', '/']);
  expect(xml.match(/<loc>/g)).toHaveLength(2);
  expect(xml).toContain('&amp;x=1');
});
