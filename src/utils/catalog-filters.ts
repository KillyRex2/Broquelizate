// src/utils/catalog-filters.ts
//
// Lo que la dirección de /products puede llevar, en un solo lugar.
//
// Lo leen tres piezas que no se ven entre sí: la página (servidor), el panel de
// filtros y la paginación (navegador). Cada una tenía su propia lista, y la de
// la paginación no conocía `type` ni `engraving`: al pasar a la página 2 de
// "Joyería personalizada" el filtro se perdía y aparecía el catálogo entero.

/**
 * Tope del control de precio. Es el extremo de la barra, no un límite del
 * catálogo: en el tope el panel dice "Todo" y "$5,000+", así que ahí no se
 * filtra nada.
 */
export const PRICE_FILTER_MAX = 5000;

/** El primero es el orden por omisión y no se escribe en la dirección. */
export const CATALOG_SORTS = [
  { value: 'name', label: 'Nombre A-Z', sortBy: 'name', sortOrder: 'asc' },
  { value: 'price-asc', label: 'Precio: menor a mayor', sortBy: 'price', sortOrder: 'asc' },
  { value: 'price-desc', label: 'Precio: mayor a menor', sortBy: 'price', sortOrder: 'desc' },
] as const;

/** El orden pedido, o el de omisión si no se reconoce. */
export function catalogSort(value: string | null | undefined) {
  return CATALOG_SORTS.find(s => s.value === value) ?? CATALOG_SORTS[0];
}

const CATALOG_PARAMS = [
  'category', 'type', 'piercing', 'maxPrice', 'search', 'stockFilter', 'engraving', 'sort',
] as const;

/**
 * Los filtros vigentes, para cambiar de página sin perderlos. Solo los que el
 * catálogo entiende: así no se arrastran fbclid, utm_source y compañía.
 */
export function currentCatalogParams(params: URLSearchParams): Record<string, string> {
  const vigentes: Record<string, string> = {};
  for (const key of CATALOG_PARAMS) {
    const value = params.get(key);
    if (value) vigentes[key] = value;
  }
  return vigentes;
}
