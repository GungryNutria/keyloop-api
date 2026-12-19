import { aE164, celularVisible, consentimientoVigente, esTelefonoProvisional, exigeTelefono, normalizarCelular, normalizarCelularMx, normalizarCorreo, TELEFONO_PROVISIONAL } from './contacto';

describe('normalizarCorreo (P-OPC-8)', () => {
  it('recorta, pasa a minúsculas y acepta correos bien formados', () => {
    expect(normalizarCorreo('  Ana.Perez+caja@Demo.Test ')).toBe('ana.perez+caja@demo.test');
    expect(normalizarCorreo('a@b.co')).toBe('a@b.co');
    expect(normalizarCorreo('a@sub.dominio.com.mx')).toBe('a@sub.dominio.com.mx');
  });

  it.each([
    'sin-arroba', 'a@@b.co', 'a@b@c.co', '@demo.test', 'a@', 'a@demo', 'a@demo.', 'a@.demo.co', 'a@demo..co', 'a@demo.c', 'a@demo.c0m',
    'a b@demo.test', 'a@de mo.test', 'a..b@demo.test', '.a@demo.test', 'a.@demo.test', 'a@-demo.test', 'a@demo-.test', 'á@demo.test', '', '   ',
  ])('rechaza %j', (malo) => {
    expect(normalizarCorreo(malo)).toBeNull();
  });
});

describe('normalizarCelular', () => {
  it('acepta 10 dígitos con separadores y rechaza lo demás', () => {
    expect(normalizarCelular('871 000-0010')).toBe('8710000010');
    expect(normalizarCelular('(871) 000.0010')).toBe('8710000010');
    expect(normalizarCelular('871000001')).toBeNull();
    expect(normalizarCelular('87100000101')).toBeNull();
    expect(normalizarCelular('87100x0010')).toBeNull();
    expect(normalizarCelular('')).toBeNull();
    expect(normalizarCelular(null)).toBeNull();
  });
});

describe('teléfono provisional (003/REQ-10 a REQ-13)', () => {
  it('es 0000000000 y solo ese valor cuenta como provisional', () => {
    expect(TELEFONO_PROVISIONAL).toBe('0000000000');
    expect(esTelefonoProvisional('0000000000')).toBe(true);
    expect(esTelefonoProvisional('8710000001')).toBe(false);
    expect(esTelefonoProvisional(null)).toBe(false);
  });

  it('residente, proveedor y escolar exigen teléfono; visita y personal especial, no', () => {
    expect(['residente', 'proveedor', 'escolar'].map(exigeTelefono)).toEqual([true, true, true]);
    expect(['visita_programada', 'personal_especial'].map(exigeTelefono)).toEqual([false, false]);
  });

  it('celularVisible oculta el provisional y deja pasar lo demás', () => {
    expect(celularVisible('0000000000')).toBeNull();
    expect(celularVisible(null)).toBeNull();
    expect(celularVisible('8710000001')).toBe('8710000001');
  });
});

describe('normalizarCelularMx y aE164 (spec 020, AC-1)', () => {
  it('acepta 10 dígitos con separadores, con lada 52 / +52 y con el 1 de móvil (521 / +521)', () => {
    for (const x of ['8711234567', ' 871 123 4567 ', '871-123-45-67', '(871) 123.4567', '528711234567', '+52 871 123 4567', '5218711234567', '+521 (871) 123-4567']) {
      expect([x, normalizarCelularMx(x)]).toEqual([x, '8711234567']);
    }
  });

  it('rechaza lo que no son 10 dígitos de México', () => {
    for (const x of [null, undefined, '', '871123456', '87112345678', '+18711234567', '538711234567', '52871123456', '871123456a', '+52+8711234567', '++528711234567']) {
      expect([x, normalizarCelularMx(x)]).toEqual([x, null]);
    }
  });

  it('aE164 antepone +52 a 10 dígitos y rechaza lo demás', () => {
    expect(aE164('8711234567')).toBe('+528711234567');
    expect(aE164('871123456')).toBeNull();
    expect(aE164('+528711234567')).toBeNull();
  });
});

describe('consentimientoVigente (spec 021, AC-14)', () => {
  it('vale solo si aceptó y el celular es el mismo que tiene hoy el titular', () => {
    expect(consentimientoVigente({ acepta: true, celular: '8711234567' }, '8711234567')).toBe(true);
    expect(consentimientoVigente({ acepta: true, celular: '8711234567' }, '8719999999')).toBe(false);
    expect(consentimientoVigente({ acepta: false, celular: '8711234567' }, '8711234567')).toBe(false);
  });

  it('sin registro, sin celular o con el provisional no hay consentimiento', () => {
    expect(consentimientoVigente(null, '8711234567')).toBe(false);
    expect(consentimientoVigente(undefined, '8711234567')).toBe(false);
    expect(consentimientoVigente({ acepta: true, celular: '8711234567' }, null)).toBe(false);
    expect(consentimientoVigente({ acepta: true, celular: TELEFONO_PROVISIONAL }, TELEFONO_PROVISIONAL)).toBe(false);
  });
});
