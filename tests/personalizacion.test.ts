import { describe, expect, it } from 'vitest';
import { generateFieldId, getCustomizationExtra, parseCustomizationFields, piecesFieldForText } from '@/utils/customization';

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
