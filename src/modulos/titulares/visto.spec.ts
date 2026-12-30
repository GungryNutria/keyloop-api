import { ErrorApi } from '../../comun/error-api';
import { TELEFONO_PROVISIONAL } from '../../core/contacto';
import { exigirVistos } from './visto';

/** SCRUM-85: qué cuenta como «otra persona lo cambió». */
describe('exigirVistos', () => {
  const revisa = (campo: string, vigente: string | boolean | null, nuevo: string | boolean | null | undefined, visto?: string | boolean | null) => {
    try {
      exigirVistos([campo], { [campo]: vigente }, { [campo]: nuevo }, { [campo]: visto });
      return null;
    } catch (e) {
      return (e as ErrorApi).getResponse();
    }
  };

  it('409 con el campo y su valor de ahora si no es el que se veía ni el nuevo', () => {
    expect(revisa('nombre', 'Dos', 'Tres', 'Uno')).toEqual({ codigo: 'TITULAR_CAMBIO', mensaje: expect.any(String), detalles: { campos: ['nombre'], vigentes: { nombre: 'Dos' } } });
    expect(revisa('nota', null, 'b', 'a')).toMatchObject({ detalles: { campos: ['nota'], vigentes: { nota: null } } });
  });

  it('pasa si nadie lo cambió, si ya vale lo nuevo, si no se manda o si no viene lo visto', () => {
    expect(revisa('nombre', 'Uno', 'Dos', ' Uno ')).toBeNull();
    expect(revisa('nombre', 'Dos', ' Dos', 'Uno')).toBeNull();
    expect(revisa('nombre', 'Dos', undefined, 'Uno')).toBeNull();
    expect(revisa('nombre', 'Dos', 'Tres', undefined)).toBeNull();
    expect(() => exigirVistos(['nombre'], { nombre: 'Dos' }, { nombre: 'Tres' }, undefined)).not.toThrow();
  });

  it('vacío, nulo y el teléfono provisional son lo mismo; el formato no cuenta', () => {
    expect(revisa('nota', null, 'b', '')).toBeNull();
    expect(revisa('celular', TELEFONO_PROVISIONAL, '8710000001', null)).toBeNull();
    expect(revisa('celular', TELEFONO_PROVISIONAL, '8710000001', '8710000002')).toMatchObject({ detalles: { vigentes: { celular: null } } });
    expect(revisa('celular', '8710000001', '8710000002', '871 000-0001')).toBeNull();
    expect(revisa('correo', 'a@demo.test', 'b@demo.test', 'A@demo.test')).toBeNull();
  });
});
