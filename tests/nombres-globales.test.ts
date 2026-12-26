import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// El navegador convierte cada id del HTML en una variable de window. Si un id se
// llama igual que la librería que se carga después, la librería cree que ya está
// ahí: con id="paypal" en el checkout, los botones de PayPal nunca aparecían.
const DE_LIBRERIAS = ['paypal', 'Stripe', 'MercadoPago', 'fbq', 'Chart'];

const paginas = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter(f => /\.(astro|tsx)$/.test(f))
  .map(f => join('src', f));

describe('ids del HTML', () => {
  it('ninguno se llama como una librería externa', () => {
    const choque = new RegExp(`\\sid=["'{\`]+(${DE_LIBRERIAS.join('|')})["'\`]`);
    expect(paginas.length).toBeGreaterThan(50);
    expect(paginas.filter(f => choque.test(readFileSync(f, 'utf8').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')))).toEqual([]);
  });
});
