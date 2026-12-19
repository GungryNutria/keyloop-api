import { contarEntrante, LIMITE_ENTRANTES, tokensDeBot, type ContadorEntrantes } from './bot';

describe('tokensDeBot (spec 022)', () => {
  it('sin @ todos los alcances; con @ solo esos (sin repetir)', () => {
    expect(tokensDeBot(`${'a'.repeat(64)}@avisos+avisos`)).toEqual([{ sha256: 'a'.repeat(64), alcances: ['avisos'] }]);
  });
});

describe('contarEntrante (P-6): 20 en 10 min; el 21 pausa 10 min y se le avisa una vez', () => {
  const t0 = new Date('2026-12-19T16:00:00Z');
  const mas = (ms: number) => new Date(t0.getTime() + ms);
  const vacio = { ventanaInicio: null, entrantesVentana: 0, silenciadoHasta: null };

  it('los límites son los de P-6', () => {
    expect(LIMITE_ENTRANTES).toEqual({ max: 20, ventanaMs: 600_000, pausaMs: 600_000 });
  });

  it('cuenta en la ventana; justo antes de 10 min sigue en la misma; a los 10 min empieza otra', () => {
    const r1 = contarEntrante(vacio, t0);
    expect(r1).toEqual({ permitido: true, avisar: false, contador: { ventanaInicio: t0, entrantesVentana: 1, silenciadoHasta: null } });
    const r2 = contarEntrante(r1.contador, mas(60_000));
    expect(r2.contador).toMatchObject({ ventanaInicio: t0, entrantesVentana: 2 });
    expect(contarEntrante(r2.contador, mas(LIMITE_ENTRANTES.ventanaMs - 1)).contador).toMatchObject({ ventanaInicio: t0, entrantesVentana: 3 });
    expect(contarEntrante(r2.contador, mas(LIMITE_ENTRANTES.ventanaMs)).contador).toMatchObject({ ventanaInicio: mas(LIMITE_ENTRANTES.ventanaMs), entrantesVentana: 1 });
  });

  it('el 20 pasa; el 21 pausa 10 min y avisa; en la pausa no se contesta ni se avisa otra vez; al terminar vuelve a contar desde 1', () => {
    let c: ContadorEntrantes = vacio;
    for (let i = 1; i <= 20; i++) {
      const r = contarEntrante(c, mas(i * 1000));
      expect([i, r.permitido, r.avisar]).toEqual([i, true, false]);
      c = r.contador;
    }
    expect(c.entrantesVentana).toBe(20);
    const r21 = contarEntrante(c, mas(21_000));
    expect(r21).toEqual({ permitido: false, avisar: true, contador: { ventanaInicio: null, entrantesVentana: 0, silenciadoHasta: mas(21_000 + LIMITE_ENTRANTES.pausaMs) } });
    c = r21.contador;
    expect(contarEntrante(c, mas(22_000))).toEqual({ permitido: false, avisar: false, contador: c });
    expect(contarEntrante(c, mas(21_000 + LIMITE_ENTRANTES.pausaMs - 1)).permitido).toBe(false);
    expect(contarEntrante(c, mas(21_000 + LIMITE_ENTRANTES.pausaMs))).toEqual({
      permitido: true, avisar: false, contador: { ventanaInicio: mas(21_000 + LIMITE_ENTRANTES.pausaMs), entrantesVentana: 1, silenciadoHasta: null },
    });
  });

  it('una ventana vencida no cuenta lo de antes: 20 viejos más 1 nuevo pasa', () => {
    const lleno = { ventanaInicio: t0, entrantesVentana: 20, silenciadoHasta: null };
    expect(contarEntrante(lleno, mas(LIMITE_ENTRANTES.ventanaMs)).permitido).toBe(true);
    expect(contarEntrante(lleno, mas(LIMITE_ENTRANTES.ventanaMs - 1)).permitido).toBe(false);
  });
});
