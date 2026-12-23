import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const ruta = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * `astro:db` solo existe dentro de Astro. Aquí se resuelve a una base SQLite en
 * memoria creada con las MISMAS tablas de db/config.ts, así que las pruebas
 * ejecutan SQL de verdad: un descuento mal escrito falla aquí y no en la tienda.
 *
 * db/config.ts es el único que recibe el módulo original, porque de él saca
 * defineTable y column.
 */
const astroDb = {
  name: 'astro-db-en-memoria',
  enforce: 'pre' as const,
  resolveId(id: string, importer?: string) {
    if (id !== 'astro:db') return;
    return importer?.endsWith('/db/config.ts')
      ? ruta('./node_modules/@astrojs/db/dist/runtime/virtual.js')
      : ruta('./tests/support/astro-db.ts');
  },
};

export default defineConfig({
  plugins: [astroDb],
  resolve: { alias: { '@': ruta('./src') } },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    restoreMocks: true,
  },
});
