// ============================================================
// src/utils/customization.ts
// ============================================================

/**
 * Definición de un campo de personalización configurable por el admin.
 * Se guarda como JSON array en Product.customizationFields
 */
export type CustomizationFieldType = 'text' | 'image' | 'select' | 'pieces';

export interface CustomizationField {
  id: string;
  type: CustomizationFieldType;
  label: string;
  placeholder?: string;
  maxLength?: number;       // Solo para type: "text"
  maxSize?: number;         // MB, solo para type: "image"
  accept?: string[];        // MIME types, solo para type: "image"
  options?: string[];       // Solo para type: "select"
  perPiece?: boolean;       // Solo para type: "text": un texto por cada pieza elegida
  piecesFieldId?: string;   // Solo para "text" con perPiece: a qué grupo de piezas sigue la cuenta.
                            // Vacío = el primer grupo, que es como se comportaba
                            // cuando solo podía haber uno.
  minPieces?: number;       // Solo para type: "pieces": piezas incluidas en el precio (y mínimo)
  maxPieces?: number;       // Solo para type: "pieces": máximo que puede elegir el cliente
  pricePerPiece?: number;   // Solo para type: "pieces": costo de cada pieza extra (MXN)
  required: boolean;
  order: number;
}

/**
 * Valor enviado por el cliente al agregar al carrito.
 * Se guarda como JSON array en order_items.customizationData
 */
export interface CustomizationValue {
  fieldId: string;
  label: string;
  type: CustomizationFieldType;
  value: string;            // Texto, URL de imagen, opción seleccionada o número de piezas
}

// ── Número de piezas (dijes) ─────────────────────────────────

/** Tope absoluto de piezas que se puede configurar. */
export const PIECES_HARD_LIMIT = 10;

/** Configuración de un campo de piezas, con valores por defecto y acotada. */
export function piecesConfig(field: Partial<CustomizationField>) {
  const min = Math.max(1, Math.min(PIECES_HARD_LIMIT, Math.floor(Number(field.minPieces) || 1)));
  const max = Math.max(min, Math.min(PIECES_HARD_LIMIT, Math.floor(Number(field.maxPieces) || 5)));
  const price = Math.max(0, Number(field.pricePerPiece) || 0);
  return { min, max, price };
}

/** Todos los grupos de piezas del producto, en el orden en que se muestran. */
export function findPiecesFields(fields: CustomizationField[]): CustomizationField[] {
  return fields.filter(f => f.type === 'pieces');
}

/**
 * Primer grupo de piezas.
 *
 * Se conserva porque un producto con un solo grupo —que son casi todos— se
 * sigue leyendo igual, y porque es el grupo al que sigue un texto por pieza
 * que no dice a cuál sigue.
 */
export function findPiecesField(fields: CustomizationField[]): CustomizationField | undefined {
  return fields.find(f => f.type === 'pieces');
}

/**
 * A qué grupo de piezas le lleva la cuenta un campo de texto por pieza.
 *
 * Antes sobraba la pregunta porque solo podía haber un grupo. Ahora una
 * pulsera puede llevar corazones y piedritas, y "un texto por cada pieza"
 * tiene que decir de cuál de los dos. Sin `piecesFieldId` se toma el primero,
 * que es exactamente lo que hacían los productos configurados hasta hoy.
 */
export function piecesFieldForText(
  textField: CustomizationField,
  fields: CustomizationField[]
): CustomizationField | undefined {
  const grupos = findPiecesFields(fields);
  if (!grupos.length) return undefined;
  if (textField.piecesFieldId) {
    const elegido = grupos.find(g => g.id === textField.piecesFieldId);
    // Si el grupo al que seguía se borró, se cae al primero en vez de dejar
    // el campo sin cuenta: perder los textos del cliente es peor que seguir
    // al grupo equivocado, y en el admin se ve y se corrige.
    if (elegido) return elegido;
  }
  return grupos[0];
}

export interface ExtraDeGrupo {
  fieldId: string;
  label: string;
  pieces: number;
  incluidas: number;
  extra: number;
}

/**
 * Cuánto se suma al precio unitario por la personalización elegida.
 *
 * Suma TODOS los grupos de piezas: (piezas - incluidas) × precio por pieza de
 * cada uno. Antes solo contaba el primero, que con un único grupo daba el
 * mismo resultado; con una pulsera de corazones Y piedritas, el segundo grupo
 * se habría regalado.
 *
 * Sin valor de piezas (no personalizó, o venta de mostrador) no se cobra
 * extra. `error` trae el motivo del PRIMER grupo inválido (manipulado o fuera
 * de rango) y en ese caso no se cobra nada: un valor manipulado invalida el
 * renglón entero, no solo su grupo.
 */
export function getCustomizationExtra(
  fields: CustomizationField[],
  values: unknown
): { extra: number; pieces: number | null; error: string | null; desglose: ExtraDeGrupo[] } {
  const grupos = findPiecesFields(fields);
  const vacio = { extra: 0, pieces: null, error: null, desglose: [] as ExtraDeGrupo[] };
  if (!grupos.length) return vacio;

  // Puede llegar como texto JSON (así se guarda en order_items)
  if (typeof values === 'string') {
    try { values = JSON.parse(values); } catch { values = null; }
  }
  if (!Array.isArray(values)) return vacio;

  let total = 0;
  const desglose: ExtraDeGrupo[] = [];

  for (const field of grupos) {
    const value = values.find((v: any) => v && v.fieldId === field.id);
    if (!value || String((value as any).value ?? '').trim() === '') continue;

    const { min, max, price } = piecesConfig(field);
    const raw = String((value as any).value).trim();
    const pieces = Number(raw);
    if (!/^\d+$/.test(raw) || pieces < min || pieces > max) {
      return { extra: 0, pieces: null, error: `"${field.label}" debe ser entre ${min} y ${max}`, desglose: [] };
    }

    const extra = Math.round((pieces - min) * price * 100) / 100;
    total += extra;
    desglose.push({ fieldId: field.id, label: field.label, pieces, incluidas: min, extra });
  }

  return {
    extra: Math.round(total * 100) / 100,
    // Se mantiene por compatibilidad: las piezas del primer grupo que traiga
    // valor. Para varios grupos hay que leer `desglose`.
    pieces: desglose.length ? desglose[0]!.pieces : null,
    error: null,
    desglose,
  };
}

/**
 * Parsea el JSON de customizationFields de la DB a un array tipado.
 */
export function parseCustomizationFields(raw: string | null | undefined): CustomizationField[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    parsed.sort((a: CustomizationField, b: CustomizationField) => a.order - b.order);
    return withUniqueFieldIds(parsed as CustomizationField[]);
  } catch {
    return [];
  }
}

/**
 * Serializa un array de campos a JSON string para guardar en la DB.
 */
export function serializeCustomizationFields(fields: CustomizationField[]): string {
  return JSON.stringify(fields);
}

/**
 * Parsea el JSON de customizationData de un order_item.
 */
export function parseCustomizationData(raw: string | null | undefined): CustomizationValue[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch {
    return [];
  }
}

/**
 * Completa lo que viene en la cookie del carrito —campo y valor— con la etiqueta
 * y el tipo que el producto tiene hoy. Si el campo ya no existe se conserva lo
 * que escribió la clienta: perderlo en silencio es peor que una etiqueta genérica.
 *
 * Sale en el orden de la ficha, no en el que se fueron llenando los campos.
 */
export function hydrateCustomization(
  fields: CustomizationField[],
  values: Array<Pick<CustomizationValue, 'fieldId' | 'value'> & Partial<CustomizationValue>> | undefined
): CustomizationValue[] {
  const posicion = (id: string) => {
    const i = fields.findIndex(f => f.id === id);
    return i === -1 ? fields.length : i;
  };
  return [...(values ?? [])].sort((a, b) => posicion(a.fieldId) - posicion(b.fieldId)).map(v => {
    const field = fields.find(f => f.id === v.fieldId);
    return {
      fieldId: v.fieldId,
      label: field?.label ?? v.label ?? 'Personalización',
      type: field?.type ?? v.type ?? 'text',
      value: String(v.value),
    };
  });
}

/**
 * Verifica si un producto tiene personalización habilitada.
 */
export function hasCustomization(raw: string | null | undefined): boolean {
  return parseCustomizationFields(raw).length > 0;
}

/**
 * Verifica si un producto tiene campos de tipo imagen.
 */
export function hasImageCustomization(raw: string | null | undefined): boolean {
  return parseCustomizationFields(raw).some(f => f.type === 'image');
}

/**
 * Verifica si un producto tiene campos de tipo texto.
 */
export function hasTextCustomization(raw: string | null | undefined): boolean {
  return parseCustomizationFields(raw).some(f => f.type === 'text');
}

/**
 * Genera el id de un campo nuevo: legible (sale del nombre inicial) y distinto
 * de todos los de `usados`.
 *
 * El id se asigna UNA vez, al crear el campo, y no vuelve a cambiar aunque el
 * campo se renombre. Es la llave con la que se guarda la elección del cliente
 * en su carrito y con la que el servidor cobra las piezas extra: si cambiara
 * al renombrar, los carritos que ya existen dejarían de cuadrar con el
 * producto y esas piezas se irían sin cobrar.
 */
export function generateFieldId(label: string, usados: Iterable<string> = []): string {
  const base = label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    || 'campo';

  const ocupados = new Set(usados);
  if (!ocupados.has(base)) return base;
  let n = 2;
  while (ocupados.has(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

/**
 * Separa los campos que comparten id.
 *
 * El panel llegó a guardar así dos campos con el mismo nombre, y con el mismo
 * id el servidor no puede distinguir los corazones de las piedritas. El
 * primero conserva el suyo, que es el que ya está en carritos y pedidos; los
 * repetidos (y los que no traen) reciben uno nuevo. Si no hay repetidos,
 * devuelve los mismos campos sin tocarlos.
 *
 * El resultado depende solo de la lista, sin azar ni reloj: la ficha, el
 * carrito y el cobro la leen por separado y tienen que llegar al mismo id.
 */
export function withUniqueFieldIds<T extends { id: string; label: string }>(fields: T[]): T[] {
  const reservados = new Set(fields.map(f => f.id).filter(Boolean));
  const vistos = new Set<string>();

  return fields.map(field => {
    if (field.id && !vistos.has(field.id)) {
      vistos.add(field.id);
      return field;
    }
    const id = generateFieldId(field.label || '', reservados);
    reservados.add(id);
    vistos.add(id);
    return { ...field, id };
  });
}

/**
 * Valida que los valores del cliente cumplan con la configuración.
 * Retorna array de errores (vacío = todo OK).
 */
export function validateCustomizationValues(
  fields: CustomizationField[],
  values: CustomizationValue[]
): string[] {
  const errors: string[] = [];

  for (const field of fields) {
    const value = values.find(v => v.fieldId === field.id);

    if (field.required && (!value || !value.value.trim())) {
      errors.push(`"${field.label}" es obligatorio`);
      continue;
    }

    if (!value || !value.value.trim()) continue;

    switch (field.type) {
      case 'text': {
        // Con un texto por pieza llegan todos juntos ("Pieza 1: Ana | Pieza 2:
        // Luis") y el máximo es de cada uno, no de la suma.
        const textos = field.perPiece
          ? value.value.split(' | ').map(t => t.replace(/^Pieza \d+: /, ''))
          : [value.value];
        if (field.maxLength && textos.some(t => t.length > field.maxLength!)) {
          errors.push(`"${field.label}" excede el máximo de ${field.maxLength} caracteres`);
        }
        break;
      }
      case 'select':
        if (field.options && !field.options.includes(value.value)) {
          errors.push(`"${field.label}" tiene una opción inválida`);
        }
        break;
      case 'image':
        if (!value.value.startsWith('http')) {
          errors.push(`"${field.label}" requiere una imagen válida`);
        }
        break;
      case 'pieces': {
        const { error } = getCustomizationExtra([field], [value]);
        if (error) errors.push(error);
        break;
      }
    }
  }

  return errors;
}