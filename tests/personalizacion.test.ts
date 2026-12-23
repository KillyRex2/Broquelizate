import { describe, expect, it } from 'vitest';
import {
  generateFieldId, getCustomizationExtra, hydrateCustomization, parseCustomizationFields, piecesFieldForText,
  validateCustomizationValues,
} from '@/utils/customization';

const piezas = (id: string, label: string, minPieces: number, maxPieces: number, pricePerPiece: number, order = 0) =>
  ({ id, type: 'pieces' as const, label, required: true, minPieces, maxPieces, pricePerPiece, order });

const corazones = piezas('corazones', 'Corazones', 1, 8, 30);
const piedritas = piezas('piedritas', 'Piedritas', 2, 6, 45, 1);

describe('costo de las piezas extra', () => {
  it('suma todos los grupos', () => {
    const r = getCustomizationExtra([corazones, piedritas], [{ fieldId: 'corazones', value: '5' }, { fieldId: 'piedritas', value: '4' }]);
    expect(r.extra).toBe(4 * 30 + 2 * 45);
  });

  it('lo incluido no se cobra', () => {
    expect(getCustomizationExtra([corazones], [{ fieldId: 'corazones', value: '1' }]).extra).toBe(0);
  });

  it.each(['0', '9', '-3', '2.5', 'abc', '1e1'])('rechaza una cantidad fuera de rango o inventada: %s', value => {
    const r = getCustomizationExtra([corazones], [{ fieldId: 'corazones', value }]);
    expect(r).toMatchObject({ extra: 0, error: '"Corazones" debe ser entre 1 y 8' });
  });

  it('acepta el JSON tal como se guarda en el pedido', () => {
    expect(getCustomizationExtra([corazones], JSON.stringify([{ fieldId: 'corazones', value: '3' }])).extra).toBe(60);
  });
});

describe('id de los campos', () => {
  it('no repite uno que ya existe', () => {
    expect(generateFieldId('Número de piezas')).toBe('numero_de_piezas');
    expect(generateFieldId('Número de piezas', ['numero_de_piezas', 'numero_de_piezas_2'])).toBe('numero_de_piezas_3');
  });

  it('separa los repetidos que se guardaron antes, siempre igual', () => {
    const raw = JSON.stringify([piezas('dijes', 'Dijes', 1, 5, 10, 0), piezas('dijes', 'Dijes', 1, 5, 20, 1)]);
    const ids = parseCustomizationFields(raw).map(f => f.id);
    expect(ids).toEqual(['dijes', 'dijes_2']);
    expect(parseCustomizationFields(raw).map(f => f.id)).toEqual(ids);
  });

  it('un texto por pieza sigue al grupo que tiene asignado', () => {
    const texto = { id: 't', type: 'text' as const, label: 'Letra', required: true, perPiece: true, piecesFieldId: 'piedritas', order: 2 };
    expect(piecesFieldForText(texto, [corazones, piedritas, texto])?.id).toBe('piedritas');
    expect(piecesFieldForText({ ...texto, piecesFieldId: undefined }, [corazones, piedritas, texto])?.id).toBe('corazones');
  });

  it.each(['', 'no es json', '{}', null])('un valor dañado no rompe la ficha: %s', raw => {
    expect(parseCustomizationFields(raw)).toEqual([]);
  });
});

describe('campos obligatorios', () => {
  const nombre = { id: 'n', type: 'text' as const, label: 'Nombre', required: true, maxLength: 5, order: 0 };
  const con = (value: string) => [{ fieldId: 'n', label: 'Nombre', type: 'text' as const, value }];

  it.each([[[]], [con('')], [con('   ')]])('uno vacío no pasa', values => {
    expect(validateCustomizationValues([nombre], values)).toEqual(['"Nombre" es obligatorio']);
  });

  it('con un texto por pieza, el máximo es de cada uno y no de la suma', () => {
    const porPieza = { ...nombre, perPiece: true };
    expect(validateCustomizationValues([porPieza], con('Pieza 1: Ana | Pieza 2: Luisa'))).toEqual([]);
    expect(validateCustomizationValues([porPieza], con('Pieza 1: Ana | Pieza 2: Fernanda'))).toHaveLength(1);
  });
});

describe('lo que viene de la cookie del carrito', () => {
  it('toma la etiqueta que el producto tiene hoy', () => {
    expect(hydrateCustomization([corazones], [{ fieldId: 'corazones', value: '3' }]))
      .toEqual([{ fieldId: 'corazones', label: 'Corazones', type: 'pieces', value: '3' }]);
  });

  it('si el campo ya no existe, no pierde lo que escribió la clienta', () => {
    expect(hydrateCustomization([], [{ fieldId: 'x', value: 'Ana' }])[0]).toMatchObject({ value: 'Ana', label: 'Personalización' });
  });
});
