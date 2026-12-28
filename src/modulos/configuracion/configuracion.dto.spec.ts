import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { EditarConfiguracionDto } from './configuracion.dto';

describe('datos de la privada para los documentos (spec 045)', () => {
  const vale = (casetaNorte: unknown) => validateSync(plainToInstance(EditarConfiguracionDto, { casetaResidentes: casetaNorte })).length === 0;
  it('acepta lo que el PDF puede escribir, también con el acento suelto, y rechaza al guardar las letras que no tiene', () => {
    expect(['Caseta Ñandú 2 (Norte)', 'Caseta Jose\u0301', '', null].map(vale)).toEqual([true, true, true, true]);
    expect(['Caseta Łódź', 'Caseta 李', 'Caseta Đ', 'Č Norte'].map(vale)).toEqual([false, false, false, false]);
  });
});
