import { contarEntrante, LIMITE_ENTRANTES, tokensDeBot, type ContadorEntrantes } from './bot';

describe('tokensDeBot (spec 022)', () => {
  it('sin @ todos los alcances; con @ solo esos (sin repetir)', () => {
    expect(tokensDeBot(`${'a'.repeat(64)}@avisos+avisos`)).toEqual([{ sha256: 'a'.repeat(64), alcances: ['avisos'] }]);
  });
});

describe('contarEntrante: 30 en 10 min; quien se pasa, 1 h en silencio', () => {
  const t0 = new Date('2026-12-19T16:00:00Z');
  const mas = (ms: number) => new Date(t0.getTime() + ms);
  const vacio = { ventanaInicio: null, entrantesVentana: 0, silenciadoHasta: null };

  it('cuenta en la ventana y la reinicia al pasar 10 min', () => {
    const r1 = contarEntrante(vacio, t0);
    expect(r1).toEqual({ permitido: true, contador: { ventanaInicio: t0, entrantesVentana: 1, silenciadoHasta: null } });
    const r2 = contarEntrante(r1.contador, mas(60_000));
    expect(r2.contador).toMatchObject({ ventanaInicio: t0, entrantesVentana: 2 });
    expect(contarEntrante(r2.contador, mas(LIMITE_ENTRANTES.ventanaMs)).contador).toMatchObject({ ventanaInicio: mas(LIMITE_ENTRANTES.ventanaMs), entrantesVentana: 1 });
  });

  it('el 31 silencia 1 h; durante el silencio no cuenta; después vuelve a empezar', () => {
    let c: ContadorEntrantes = { ...vacio, ventanaInicio: t0, entrantesVentana: 30 };
    const r = contarEntrante(c, mas(1000));
    expect(r).toEqual({ permitido: false, contador: { ventanaInicio: t0, entrantesVentana: 31, silenciadoHasta: mas(1000 + LIMITE_ENTRANTES.silencioMs) } });
    c = r.contador;
    expect(contarEntrante(c, mas(2000))).toEqual({ permitido: false, contador: c });
    expect(contarEntrante(c, mas(1000 + LIMITE_ENTRANTES.silencioMs))).toMatchObject({ permitido: true, contador: { entrantesVentana: 1, silenciadoHasta: null } });
  });
});
