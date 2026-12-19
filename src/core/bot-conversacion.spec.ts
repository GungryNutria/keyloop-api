import {
  CALLA_OFICINA_MS, comando, conversar, CONVERSACION_NUEVA, INACTIVIDAD_MS, MAX_FILAS, menu, mesBot, OPCION, pesosBot, REAVISO_SIN_REGISTRO_MS, respuestasAdeudo,
  type Conversacion, type Entrada, type Respuesta, type TitularBot,
} from './bot-conversacion';

const AHORA = new Date('2026-12-19T16:00:00Z');
const despues = (ms: number) => new Date(AHORA.getTime() + ms);
const t = (id: string, extra: Partial<TitularBot> = {}): TitularBot => ({ id, nombre: `Titular ${id}`, privadaNombre: 'Demo Norte', unidad: 'UNO-A-101', botActivo: true, ...extra });
const texto = (x: string): Entrada => ({ tipo: 'texto', texto: x });
const opcion = (id: string): Entrada => ({ tipo: 'opcion', id });
const en = (c: Partial<Conversacion>): Conversacion => ({ ...CONVERSACION_NUEVA, ultimoEntranteEn: AHORA.toISOString(), ...c });
const ids = (r: Respuesta) => (r.tipo === 'botones' ? r.botones.map((b) => b.id) : r.tipo === 'lista' ? r.filas.map((f) => f.id) : []);

describe('conversar (spec 022, T-1)', () => {
  describe('identidad por celular', () => {
    it('sin titulares: "no registrado" una vez cada 24 h; mientras tanto, silencio', () => {
      const p1 = conversar(CONVERSACION_NUEVA, texto('hola'), [], AHORA);
      expect(p1.respuestas).toEqual([{ tipo: 'texto', texto: expect.stringContaining('no está registrado') }]);
      expect(p1.conversacion.sinRegistroAvisadoEn).toBe(AHORA.toISOString());
      const p2 = conversar(p1.conversacion, texto('hola?'), [], despues(REAVISO_SIN_REGISTRO_MS - 1));
      expect(p2.respuestas).toEqual([]);
      expect(p2.conversacion.sinRegistroAvisadoEn).toBe(AHORA.toISOString());
      expect(conversar(p2.conversacion, texto('hola'), [], despues(REAVISO_SIN_REGISTRO_MS)).respuestas).toHaveLength(1);
    });

    it('AC-13: con titulares pero ninguno con el bot encendido, silencio total y sin tocar el estado (ni BAJA)', () => {
      const previa = en({ estado: 'menu', titularId: 'a' });
      for (const e of [texto('hola'), texto('BAJA'), opcion(OPCION.adeudo)]) {
        const p = conversar(previa, e, [t('a', { botActivo: false })], AHORA);
        expect(p).toEqual({ conversacion: previa, respuestas: [], efecto: null });
        expect(p.conversacion).toBe(previa); // el servicio no la guarda
      }
    });

    it('un titular: saludo y menú (sin "Cambiar titular")', () => {
      const p = conversar(CONVERSACION_NUEVA, texto('hola'), [t('a')], AHORA);
      expect(p.conversacion).toMatchObject({ estado: 'menu', titularId: 'a', ultimoEntranteEn: AHORA.toISOString() });
      expect(p.respuestas).toHaveLength(1);
      expect(ids(p.respuestas[0])).toEqual([OPCION.adeudo, OPCION.oficina]);
      expect(p.respuestas[0]).toMatchObject({ texto: expect.stringContaining('Hola, soy el asistente') });
    });

    it('varios: lista para elegir (solo los de privadas con bot), elegir lleva al menú con "Cambiar titular"', () => {
      const tit = [t('a'), t('b', { unidad: null, privadaNombre: 'Demo Sur' }), t('c', { botActivo: false })];
      const p1 = conversar(CONVERSACION_NUEVA, texto('hola'), tit, AHORA);
      expect(p1.conversacion).toMatchObject({ estado: 'elegir_titular', opciones: ['a', 'b'], titularId: null });
      expect(p1.respuestas[0]).toMatchObject({ tipo: 'lista', filas: [{ id: 'titular:0', descripcion: 'Demo Norte · UNO-A-101' }, { id: 'titular:1', descripcion: 'Demo Sur' }] });
      const p2 = conversar(p1.conversacion, opcion('titular:1'), tit, AHORA);
      expect(p2.conversacion).toMatchObject({ estado: 'menu', titularId: 'b', opciones: [] });
      expect(ids(p2.respuestas[0])).toEqual([OPCION.adeudo, OPCION.oficina, OPCION.cambiar]);
    });

    it('al elegir, una opción fuera de la lista o un texto repite la lista', () => {
      const tit = [t('a'), t('b')];
      const eligiendo = en({ estado: 'elegir_titular', opciones: ['a', 'b'] });
      for (const e of [opcion('titular:7'), opcion('titular:x'), texto('el primero')]) {
        const p = conversar(eligiendo, e, tit, AHORA);
        expect(p.conversacion.estado).toBe('elegir_titular');
        expect(p.respuestas[0]).toMatchObject({ tipo: 'lista', texto: expect.stringContaining('Elige un titular') });
      }
    });

    it('"Cambiar titular" vuelve a la lista; con más de 10 titulares muestra 10 y avisa', () => {
      const tit = Array.from({ length: 12 }, (_, i) => t(`t${i}`, { nombre: `Un nombre muy largo número ${i}` }));
      const p = conversar(en({ estado: 'menu', titularId: 't1' }), opcion(OPCION.cambiar), tit, AHORA);
      expect(p.conversacion).toMatchObject({ estado: 'elegir_titular', titularId: null });
      const lista = p.respuestas[0] as Extract<Respuesta, { tipo: 'lista' }>;
      expect(lista.filas).toHaveLength(MAX_FILAS);
      expect(lista.filas[0].titulo.length).toBeLessThanOrEqual(24);
      expect(lista.texto).toContain('hablar');
    });

    it('si el titular elegido ya no es de este celular (o apagaron su bot), se vuelve a elegir', () => {
      const p = conversar(en({ estado: 'menu', titularId: 'viejo' }), opcion(OPCION.adeudo), [t('a'), t('b')], AHORA);
      expect(p.conversacion).toMatchObject({ estado: 'elegir_titular', titularId: null });
      expect(p.efecto).toBeNull();
    });
  });

  describe('menú', () => {
    const menuDe = (titularId = 'a') => en({ estado: 'menu', titularId });

    it('ver lo que debo: efecto ver_adeudo, sin respuesta propia (la arma respuestasAdeudo)', () => {
      expect(conversar(menuDe(), opcion(OPCION.adeudo), [t('a')], AHORA)).toMatchObject({ respuestas: [], efecto: { tipo: 'ver_adeudo', titularId: 'a', varios: false } });
    });

    it('un botón de la plantilla de aviso funciona aunque la conversación esté en inicio', () => {
      expect(conversar(CONVERSACION_NUEVA, opcion(OPCION.adeudo), [t('a')], AHORA).efecto).toEqual({ tipo: 'ver_adeudo', titularId: 'a', varios: false });
    });

    it('pagar todavía no: "pronto" y el menú', () => {
      const p = conversar(menuDe(), opcion(OPCION.pagar), [t('a')], AHORA);
      expect(p.respuestas.map((r) => r.tipo)).toEqual(['texto', 'botones']);
      expect(p.respuestas[0]).toMatchObject({ texto: expect.stringContaining('Muy pronto') });
    });

    it('texto libre: "no te entendí" y el menú; MENU (con acentos o mayúsculas) vuelve a saludar', () => {
      expect(conversar(menuDe(), texto('cuánto debo'), [t('a')], AHORA).respuestas[0]).toMatchObject({ texto: expect.stringContaining('No te entendí') });
      expect(conversar(menuDe(), { tipo: 'otro' }, [t('a')], AHORA).respuestas[0]).toMatchObject({ texto: expect.stringContaining('No te entendí') });
      expect(conversar(menuDe(), texto('  Menú '), [t('a')], AHORA).respuestas[0]).toMatchObject({ texto: expect.stringContaining('Hola') });
      expect(conversar(menuDe(), opcion('desconocida'), [t('a')], AHORA).respuestas[0]).toMatchObject({ texto: expect.stringContaining('No te entendí') });
    });

    it('30 min sin escribir: vuelve a empezar (olvida el titular elegido entre varios)', () => {
      const viejo = en({ estado: 'menu', titularId: 'a', ultimoEntranteEn: new Date(AHORA.getTime() - INACTIVIDAD_MS - 1).toISOString() });
      expect(conversar(viejo, texto('hola'), [t('a')], AHORA).respuestas[0]).toMatchObject({ texto: expect.stringContaining('Hola') });
      expect(conversar(viejo, texto('hola'), [t('a'), t('b')], AHORA).conversacion).toMatchObject({ estado: 'elegir_titular', titularId: null });
      const reciente = en({ estado: 'menu', titularId: 'a', ultimoEntranteEn: new Date(AHORA.getTime() - INACTIVIDAD_MS).toISOString() });
      expect(conversar(reciente, texto('hola'), [t('a')], AHORA).respuestas[0]).toMatchObject({ texto: expect.stringContaining('No te entendí') });
    });
  });

  describe('hablar con la oficina', () => {
    it('el bot calla 24 h; solo MENU lo regresa; pasadas las 24 h vuelve solo', () => {
      const p1 = conversar(en({ estado: 'menu', titularId: 'a' }), opcion(OPCION.oficina), [t('a')], AHORA);
      expect(p1.conversacion).toMatchObject({ estado: 'con_oficina', calladoHasta: despues(CALLA_OFICINA_MS).toISOString() });
      expect(p1.respuestas[0]).toMatchObject({ texto: expect.stringContaining('oficina') });
      for (const e of [texto('hola'), opcion(OPCION.adeudo), { tipo: 'otro' } as Entrada]) expect(conversar(p1.conversacion, e, [t('a')], despues(60_000)).respuestas).toEqual([]);
      const menuOtraVez = conversar(p1.conversacion, texto('MENU'), [t('a')], despues(60_000));
      expect(menuOtraVez.conversacion).toMatchObject({ estado: 'menu', calladoHasta: null });
      const vuelve = conversar({ ...p1.conversacion, ultimoEntranteEn: despues(CALLA_OFICINA_MS - 60_000).toISOString() }, texto('hola'), [t('a')], despues(CALLA_OFICINA_MS + 1));
      expect(vuelve.conversacion.estado).toBe('menu');
      expect(vuelve.respuestas[0]).toMatchObject({ texto: expect.stringContaining('Hola') });
    });

    it('escribir "hablar" también pasa con la oficina', () => {
      expect(conversar(en({ estado: 'menu', titularId: 'a' }), texto('Hablar'), [t('a')], AHORA).conversacion.estado).toBe('con_oficina');
    });
  });

  describe('BAJA y ALTA', () => {
    it('cambian los avisos de todos los titulares con bot encendido, también con el bot callado', () => {
      const tit = [t('a'), t('b'), t('c', { botActivo: false })];
      const callado = en({ estado: 'con_oficina', titularId: 'a', calladoHasta: despues(3600_000).toISOString() });
      const baja = conversar(callado, texto('baja'), tit, AHORA);
      expect(baja.efecto).toEqual({ tipo: 'avisos', acepta: false, titularIds: ['a', 'b'] });
      expect(baja.respuestas[0]).toMatchObject({ texto: expect.stringContaining('ya no te mandaremos') });
      expect(baja.conversacion.estado).toBe('con_oficina');
      expect(conversar(CONVERSACION_NUEVA, texto('ALTA'), tit, AHORA).efecto).toEqual({ tipo: 'avisos', acepta: true, titularIds: ['a', 'b'] });
    });
  });
});

describe('respuestas de "Ver lo que debo"', () => {
  const a = t('a');
  it('debe: total, conceptos y menú', () => {
    const r = respuestasAdeudo(a, true, { debe: true, totalCentavos: 2088000, conceptos: [{ etiqueta: 'TAG 10000001', desdeMes: '2026-11', hastaMes: '2026-12', importeCentavos: 1800000 }, { etiqueta: 'Casa UNO-A-101', desdeMes: '2026-12', hastaMes: '2026-12', importeCentavos: 288000 }] });
    expect(r[0]).toEqual({ tipo: 'texto', texto: 'Debes $20,880.00:\n• TAG 10000001: nov 2026 a dic 2026, $18,000.00\n• Casa UNO-A-101: dic 2026, $2,880.00\n\nPaga en la caja de tu privada.' });
    expect(ids(r[1])).toEqual([OPCION.adeudo, OPCION.oficina, OPCION.cambiar]);
  });
  it('al corriente: la mensualidad que vence; sin nada o sin poder calcular, solo el menú con el aviso', () => {
    expect(respuestasAdeudo(a, false, { debe: false, totalCentavos: 9000, conceptos: [] })[0]).toMatchObject({ texto: expect.stringContaining('Tu próxima mensualidad es de $90.00') });
    expect(respuestasAdeudo(a, false, 'nada')).toEqual([menu(a, false, 'Estás al corriente y no tienes pagos pendientes.')]);
    expect(respuestasAdeudo(a, false, { debe: false, totalCentavos: 0, conceptos: [] })).toHaveLength(1);
    expect(respuestasAdeudo(a, false, null)[0]).toMatchObject({ texto: expect.stringContaining('No pude consultar') });
  });
  it('formatos', () => {
    expect([mesBot('2027-01'), pesosBot(5), pesosBot(-3), comando(' ÁLTA ')]).toEqual(['ene 2027', '$0.05', '$0.00', 'alta']);
  });
});
