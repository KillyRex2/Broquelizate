// Sustituto de `astro:db` para las pruebas: ver vitest.config.ts.
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { asDrizzleTable } from '@astrojs/db/runtime';
import { dbConfigSchema } from '../../node_modules/@astrojs/db/dist/core/schemas.js';
import { getCreateIndexQueries, getCreateTableQuery } from '../../node_modules/@astrojs/db/dist/core/queries.js';
import dbConfig from '../../db/config';

// @ts-expect-error El paquete no publica tipos para este módulo.
export * from '../../node_modules/@astrojs/db/dist/runtime/virtual.js';

const { tables } = dbConfigSchema.parse(dbConfig);

const client = createClient({ url: ':memory:' });
export const db = drizzle(client);

/** Deja la base vacía. Se llama antes de cada prueba. */
export async function resetDb(): Promise<void> {
  await client.execute('PRAGMA foreign_keys = OFF');
  for (const name of Object.keys(tables)) {
    await client.execute(`DROP TABLE IF EXISTS "${name}"`);
  }
  for (const [name, table] of Object.entries(tables)) {
    await client.execute(getCreateTableQuery(name, table));
    for (const query of getCreateIndexQueries(name, table)) await client.execute(query);
  }
}

const t = Object.fromEntries(
  Object.entries(tables).map(([name, table]) => [name, asDrizzleTable(name, table)])
) as Record<string, any>;

export const {
  User, Role, Product, ProductImage, ProductVariant, ProductVariantCombination,
  VariantCombinationItem, orders, order_items, Client, Collection, CollectionProduct,
  CatalogOption, ShippingQuote, LoginAttempt,
} = t;
