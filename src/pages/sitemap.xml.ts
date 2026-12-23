// src/pages/sitemap.xml.ts
//
// Lista de páginas para los buscadores. Se arma al pedirla, así que un producto
// nuevo aparece y uno borrado desaparece sin volver a desplegar.
import type { APIRoute } from 'astro';
import { and, db, eq, gt, Product } from 'astro:db';
import { sitemap } from '@/utils/seo';

const FIJAS = ['/', '/products', '/contact', '/aviso-de-privacidad', '/terminos-y-condiciones', '/cambios-y-devoluciones'];

export const GET: APIRoute = async () => {
  const productos = await db
    .select({ slug: Product.slug, type: Product.type })
    .from(Product)
    .where(and(eq(Product.isDeleted, false), gt(Product.stock, 0)))
    .orderBy(Product.name);

  const tipos = [...new Set(productos.map(p => p.type).filter(Boolean))];
  return new Response(
    sitemap([
      ...FIJAS,
      ...tipos.map(t => `/products?${new URLSearchParams({ type: t })}`),
      ...productos.map(p => `/products/${encodeURIComponent(p.slug)}`),
    ]),
    { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } },
  );
};
