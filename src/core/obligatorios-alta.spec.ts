import { obligatoriosDeAlta, PLACAS_MAX, placasDentroDelTope } from './obligatorios-alta';

describe('obligatoriosDeAlta (spec 040, A4, A7, A8 y A10)', () => {
  it('el teléfono es obligatorio en todos los tipos; escolar agrega lo de su puesto y el personal especial, su dependencia', () => {
    for (const tipo of ['residente', 'proveedor', 'visita_programada']) expect([tipo, obligatoriosDeAlta(tipo, null)]).toEqual([tipo, ['celular']]);
    expect(obligatoriosDeAlta('personal_especial', null)).toEqual(['celular', 'dependenciaMotivo']);
    expect(obligatoriosDeAlta('escolar', 'padre de familia')).toEqual(['celular', 'puesto', 'alumno', 'nivel']);
    expect(obligatoriosDeAlta('escolar', 'docente')).toEqual(['celular', 'puesto', 'escuela']);
    expect(obligatoriosDeAlta('escolar', undefined)).toEqual(['celular', 'puesto']);
    expect(obligatoriosDeAlta('residente', 'docente')).toEqual(['celular']); // el puesto solo cuenta en escolar
  });
});

describe('placasDentroDelTope (spec 040, A1)', () => {
  it('cuenta solo letras y números, sin guiones ni espacios', () => {
    expect(PLACAS_MAX).toBe(8);
    for (const p of ['', 'ABC-123-A', 'ABC 1234 D', '  AB-12-CD-34  ', 'ÑAB-1234']) expect([p, placasDentroDelTope(p)]).toEqual([p, true]);
    for (const p of ['ABC123456', 'ABC-123-456', 'ÑÑÑÑÑÑÑÑÑ']) expect([p, placasDentroDelTope(p)]).toEqual([p, false]);
  });
});
