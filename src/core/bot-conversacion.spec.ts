import {
  botonPago, CALLA_OFICINA_MS, comando, conversar, CONVERSACION_NUEVA, diaBot, INACTIVIDAD_MS, MAX_FILAS, menu, mesBot, OPCION, pesosBot, REAVISO_SIN_REGISTRO_MS,
  respuestasAdeudo, TEXTO, type AdeudoBot, type Conversacion, type Entrada, type Respuesta, type TitularBot,
} from './bot-conversacion';

const AHORA = new Date('2026-12-19T16:00:00Z');
const despues = (ms: number) => new Date(AHORA.getTime() + ms);
const t = (id: string, extra: Partial<TitularBot> = {}): TitularBot => ({
  id, nombre: `Titular ${id}`, privadaNombre: 'Demo Norte', unidad: 'UNO-A-101', botActivo: true, modalidad: 'por_tag', tags: 2, avisosActivos: true, ...extra,
});
const texto = (x: string): Entrada => ({ tipo: 'texto', texto: x });
const opcion = (id: string): Entrada => ({ tipo: 'opcion', id });
const en = (c: Partial<Conversacion>): Conversacion => ({ ...CONVERSACION_NUEVA, ultimoEntranteEn: AHORA.toISOString(), ...c });
const ids = (r: Respuesta) => (r.tipo === 'botones' ? r.botones.map((b) => b.id) : r.tipo === 'lista' ? r.filas.map((f) => f.id) : []);
const cuerpo = (r: Respuesta) => (r.tipo === 'documento' ? '' : r.texto);

describe('conversar (spec 022, T-1)', () => {
  describe('identidad por celular', () => {
    it('sin titulares: "no registrado" (guion b02) una vez cada 24 h; mientras tanto, silencio', () => {
      const p1 = conversar(CONVERSACION_NUEVA, texto('hola'), [], AHORA);
      expect(p1.respuestas).toEqual([{ tipo: 'texto', texto: TEXTO.sinRegistro }]);
      expect(TEXTO.sinRegistro).toContain('No encuentro este número en ninguna privada');
      expect(p1.conversacion.sinRegistroAvisadoEn).toBe(AHORA.toISOString());
      const p2 = conversar(p1.conversacion, texto('hola?'), [], despues(REAVISO_SIN_REGISTRO_MS - 1));
      expect(p2.respuestas).toEqual([]);
      expect(p2.conversacion.sinRegistroAvisadoEn).toBe(AHORA.toISOString());
      expect(conversar(p2.conversacion, texto('hola'), [], despues(REAVISO_SIN_REGISTRO_MS)).respuestas).toHaveLength(1);
    });

    it('AC-13: ninguno con el bot encendido: «Por ahora los trámites de <privada>…» una vez cada 24 h, sin efecto (salvo BAJA, N-a) y sin tocar el estado', () => {
      const previa = en({ estado: 'menu', titularId: 'a' });
      const apagados = [t('a', { botActivo: false, privadaNombre: 'Demo Sur' })];
      const p1 = conversar(previa, texto('hola'), apagados, AHORA);
      expect(p1).toEqual({
        conversacion: { ...previa, apagadoAvisadoEn: AHORA.toISOString() }, efecto: null, apagado: true,
        respuestas: [{ tipo: 'texto', texto: 'Por ahora los trámites de Demo Sur no se hacen por aquí. Acude a la caja de tu privada.' }],
      });
      for (const e of [texto('hola'), texto('ALTA'), opcion(OPCION.adeudo)]) {
        const p = conversar(p1.conversacion, e, apagados, despues(REAVISO_SIN_REGISTRO_MS - 1));
        expect(p).toEqual({ conversacion: p1.conversacion, respuestas: [], efecto: null, apagado: true });
      }
      expect(conversar(p1.conversacion, texto('hola'), apagados, despues(REAVISO_SIN_REGISTRO_MS)).respuestas).toHaveLength(1);
      const dos = conversar(CONVERSACION_NUEVA, texto('hola'), [t('a', { botActivo: false, privadaNombre: 'Demo Sur' }), t('b', { botActivo: false, privadaNombre: 'Demo Norte' })], AHORA);
      expect(dos.respuestas[0]).toMatchObject({ texto: expect.stringContaining('los trámites de Demo Sur y Demo Norte no') });
    });

    it('A5/A6: el reaviso de «no registrado» y de «bot apagado» es a las 24 h exactas: 23 h 59 min no reavisa, 24 h sí', () => {
      expect(REAVISO_SIN_REGISTRO_MS).toBe(24 * 3600_000);
      const casi = despues(23 * 3600_000 + 59 * 60_000);
      const dia = despues(24 * 3600_000);
      const sinRegistro = conversar(CONVERSACION_NUEVA, texto('hola'), [], AHORA).conversacion;
      expect([conversar(sinRegistro, texto('hola'), [], casi).respuestas.length, conversar(sinRegistro, texto('hola'), [], dia).respuestas.length]).toEqual([0, 1]);
      const apagados = [t('a', { botActivo: false })];
      const apagado = conversar(CONVERSACION_NUEVA, texto('hola'), apagados, AHORA).conversacion;
      expect(apagado.apagadoAvisadoEn).toBe(AHORA.toISOString());
      const otraVez = conversar(apagado, texto('hola'), apagados, dia);
      expect([conversar(apagado, texto('hola'), apagados, casi).respuestas.length, otraVez.respuestas.length]).toEqual([0, 1]);
      expect(otraVez.conversacion.apagadoAvisadoEn).toBe(dia.toISOString());
    });

    it('con el bot encendido el paso nunca es "apagado"', () => {
      expect(conversar(CONVERSACION_NUEVA, texto('hola'), [t('a'), t('b', { botActivo: false })], AHORA).apagado).toBe(false);
      expect(conversar(CONVERSACION_NUEVA, texto('hola'), [], AHORA).apagado).toBe(false);
    });

    it('un titular: saludo y menú en lista (sin "Cambiar de casa")', () => {
      const p = conversar(CONVERSACION_NUEVA, texto('hola'), [t('a', { nombre: 'Mariana Robles Ibarra' })], AHORA);
      expect(p.conversacion).toMatchObject({ estado: 'menu', titularId: 'a', ultimoEntranteEn: AHORA.toISOString() });
      expect(p.respuestas).toEqual([{
        tipo: 'lista', texto: 'Hola, Mariana. Soy el asistente de pagos de tu privada.\n\n*Demo Norte · UNO-A-101*\n¿Qué quieres hacer?', boton: 'Ver opciones', seccion: 'Opciones',
        pie: 'Escribe MENU para volver aquí.',
        filas: [
          { id: OPCION.adeudo, titulo: 'Ver lo que debo', descripcion: 'Tus TAGs, montos y fechas' },
          { id: OPCION.oficina, titulo: 'Hablar con la oficina', descripcion: 'Te contesta una persona' },
        ],
      }]);
    });

    it('varias casas (guion b02): «Privada · casa», el titular con sus TAGs o «cuota por casa», botón «Elegir casa»; solo privadas con bot', () => {
      const tit = [
        t('a', { nombre: 'Mariana Robles Ibarra', unidad: 'CR-114', tags: 2 }),
        t('b', { nombre: 'Mariana Robles Ibarra', unidad: 'CR-127', tags: 1 }),
        t('s', { nombre: 'Mariana Robles Ibarra', privadaNombre: 'Demo Sur', unidad: 'SM-40', modalidad: 'por_unidad', tags: 3 }),
        t('c', { botActivo: false }),
      ];
      const p1 = conversar(CONVERSACION_NUEVA, texto('hola'), tit, AHORA);
      expect(p1.conversacion).toMatchObject({ estado: 'elegir_titular', opciones: ['a', 'b', 's'], titularId: null });
      expect(p1.respuestas).toEqual([{
        tipo: 'lista', texto: 'Hola, Mariana. Tu número está en *3 casas*. ¿Con cuál seguimos?', boton: 'Elegir casa', seccion: 'Tus casas',
        filas: [
          { id: 'titular:0', titulo: 'Demo Norte · CR-114', descripcion: 'Mariana Robles Ibarra · 2 TAGs' },
          { id: 'titular:1', titulo: 'Demo Norte · CR-127', descripcion: 'Mariana Robles Ibarra · 1 TAG' },
          { id: 'titular:2', titulo: 'Demo Sur · SM-40', descripcion: 'Mariana Robles Ibarra · cuota por casa' },
        ],
      }]);
      const p2 = conversar(p1.conversacion, opcion('titular:2'), tit, AHORA);
      expect(p2.conversacion).toMatchObject({ estado: 'menu', titularId: 's', opciones: [] });
      expect(p2.respuestas[0]).toMatchObject({ tipo: 'lista', texto: 'Listo: *Demo Sur · SM-40*.\n¿Qué quieres hacer?' });
      expect(ids(p2.respuestas[0])).toEqual([OPCION.adeudo, OPCION.oficina, OPCION.cambiar]);
      expect((p2.respuestas[0] as Extract<Respuesta, { tipo: 'lista' }>).filas[2]).toEqual({ id: OPCION.cambiar, titulo: 'Cambiar de casa', descripcion: 'Ahora: Demo Sur · SM-40' });
    });

    it('un titular sin casa en una privada por casa se cuenta por TAGs; nombres distintos: «Hola.»', () => {
      const p = conversar(CONVERSACION_NUEVA, texto('hola'), [t('a', { nombre: 'Ana', unidad: null, modalidad: 'por_unidad', tags: 0 }), t('b', { nombre: 'José' })], AHORA);
      expect(p.respuestas[0]).toMatchObject({ texto: expect.stringMatching(/^Hola\. Tu número/), filas: [expect.objectContaining({ titulo: 'Demo Norte', descripcion: 'Ana · 0 TAGs' }), expect.anything()] });
    });

    it('al elegir, una opción fuera de la lista o un texto repite la lista', () => {
      const tit = [t('a'), t('b')];
      const eligiendo = en({ estado: 'elegir_titular', opciones: ['a', 'b'] });
      for (const e of [opcion('titular:7'), opcion('titular:x'), texto('el primero')]) {
        const p = conversar(eligiendo, e, tit, AHORA);
        expect(p.conversacion.estado).toBe('elegir_titular');
        expect(p.respuestas[0]).toMatchObject({ tipo: 'lista', boton: 'Elegir casa', texto: TEXTO.elegirOtraVez });
      }
    });

    it('"Cambiar de casa" vuelve a la lista; con más de 10 casas muestra 10 y avisa', () => {
      const tit = Array.from({ length: 12 }, (_, i) => t(`t${i}`, { privadaNombre: `Privada con nombre largo ${i}` }));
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
      expect(p.respuestas.map((r) => r.tipo)).toEqual(['texto', 'lista']);
      expect(p.respuestas[0]).toMatchObject({ texto: expect.stringContaining('Muy pronto') });
    });

    it('texto libre: «Todavía no entiendo…» y el menú; MENU (con acentos, mayúsculas o signos) o el botón Menú vuelven a saludar', () => {
      for (const e of [texto('cuánto debo'), { tipo: 'otro' } as Entrada, opcion('desconocida')]) {
        expect(cuerpo(conversar(menuDe(), e, [t('a')], AHORA).respuestas[0])).toMatch(/^Todavía no entiendo mensajes escritos\. Elige una opción del menú\./);
      }
      for (const e of [texto('  Menú '), texto('menu!'), opcion(OPCION.menu)]) expect(cuerpo(conversar(menuDe(), e, [t('a')], AHORA).respuestas[0])).toMatch(/^Hola/);
    });

    it('30 min sin escribir: vuelve a empezar (olvida la casa elegida entre varias)', () => {
      const viejo = en({ estado: 'menu', titularId: 'a', ultimoEntranteEn: new Date(AHORA.getTime() - INACTIVIDAD_MS - 1).toISOString() });
      expect(cuerpo(conversar(viejo, texto('hola'), [t('a')], AHORA).respuestas[0])).toMatch(/^Hola/);
      expect(conversar(viejo, texto('hola'), [t('a'), t('b')], AHORA).conversacion).toMatchObject({ estado: 'elegir_titular', titularId: null });
      const reciente = en({ estado: 'menu', titularId: 'a', ultimoEntranteEn: new Date(AHORA.getTime() - INACTIVIDAD_MS).toISOString() });
      expect(cuerpo(conversar(reciente, texto('hola'), [t('a')], AHORA).respuestas[0])).toMatch(/^Todavía no entiendo/);
    });
  });

  describe('hablar con la oficina', () => {
    it('el bot calla 24 h; solo MENU lo regresa; pasadas las 24 h vuelve solo', () => {
      const p1 = conversar(en({ estado: 'menu', titularId: 'a' }), opcion(OPCION.oficina), [t('a')], AHORA);
      expect(p1.conversacion).toMatchObject({ estado: 'con_oficina', calladoHasta: despues(CALLA_OFICINA_MS).toISOString() });
      expect(p1.respuestas).toEqual([{ tipo: 'texto', texto: 'Listo, le avisé a la oficina. Te escriben por este mismo chat.\n\nMientras, yo no contesto para no interrumpir. Para volver al menú, escribe *MENU*.' }]);
      for (const e of [texto('hola'), opcion(OPCION.adeudo), { tipo: 'otro' } as Entrada]) expect(conversar(p1.conversacion, e, [t('a')], despues(60_000)).respuestas).toEqual([]);
      const menuOtraVez = conversar(p1.conversacion, texto('MENU'), [t('a')], despues(60_000));
      expect(menuOtraVez.conversacion).toMatchObject({ estado: 'menu', calladoHasta: null });
      const vuelve = conversar({ ...p1.conversacion, ultimoEntranteEn: despues(CALLA_OFICINA_MS - 60_000).toISOString() }, texto('hola'), [t('a')], despues(CALLA_OFICINA_MS + 1));
      expect(vuelve.conversacion.estado).toBe('menu');
      expect(cuerpo(vuelve.respuestas[0])).toMatch(/^Hola/);
    });

    it('escribir "hablar" también pasa con la oficina', () => {
      expect(conversar(en({ estado: 'menu', titularId: 'a' }), texto('Hablar'), [t('a')], AHORA).conversacion.estado).toBe('con_oficina');
    });
  });

  describe('BAJA (o STOP) y ALTA', () => {
    it('BAJA da de baja a TODOS los titulares del celular (N-a); ALTA solo a los del bot encendido; también con el bot callado', () => {
      const tit = [t('a'), t('b'), t('c', { botActivo: false })];
      const callado = en({ estado: 'con_oficina', titularId: 'a', calladoHasta: despues(3600_000).toISOString() });
      const baja = conversar(callado, texto('baja'), tit, AHORA);
      expect(baja.efecto).toEqual({ tipo: 'avisos', acepta: false, titularIds: ['a', 'b', 'c'] });
      expect(baja.respuestas).toEqual([{ tipo: 'botones', texto: TEXTO.baja, botones: [{ id: OPCION.menu, titulo: 'Menú' }] }]);
      expect(baja.conversacion.estado).toBe('con_oficina');
      const alta = conversar(CONVERSACION_NUEVA, texto('ALTA'), tit, AHORA);
      expect(alta.efecto).toEqual({ tipo: 'avisos', acepta: true, titularIds: ['a', 'b'] });
      expect(alta.respuestas[0]).toMatchObject({ texto: 'Listo, otra vez te mando un aviso antes de que venza tu pago, a este número.' });
    });

    it('STOP es BAJA; se aceptan mayúsculas, acentos, espacios y signos («Baja.», «baja!», « STOP »)', () => {
      for (const x of ['STOP', 'Baja.', 'baja!', ' BAJA ', '¡Bája!', 'stop.']) expect([x, conversar(CONVERSACION_NUEVA, texto(x), [t('a')], AHORA).efecto]).toEqual([x, { tipo: 'avisos', acepta: false, titularIds: ['a'] }]);
      for (const x of ['Alta.', 'ALTA!']) expect(conversar(CONVERSACION_NUEVA, texto(x), [t('a')], AHORA).efecto).toMatchObject({ acepta: true });
      for (const x of ['dar de baja', 'bajas', 'stopp']) expect([x, conversar(en({ estado: 'menu', titularId: 'a' }), texto(x), [t('a')], AHORA).efecto]).toEqual([x, null]);
    });

    it('N-a: con el bot apagado en todas sus privadas, BAJA o STOP se aplican a todos y se confirman (sin menú), sin tocar la conversación', () => {
      const previa = en({ estado: 'menu', titularId: 'a', apagadoAvisadoEn: AHORA.toISOString() });
      const apagados = [t('a', { botActivo: false }), t('b', { botActivo: false, privadaNombre: 'Demo Sur' })];
      for (const x of ['BAJA', 'stop.']) {
        expect(conversar(previa, texto(x), apagados, despues(60_000))).toEqual({
          conversacion: previa, respuestas: [{ tipo: 'texto', texto: 'Listo, ya no te mando avisos de pago a este número.' }], efecto: { tipo: 'avisos', acepta: false, titularIds: ['a', 'b'] }, apagado: true,
        });
      }
      // ALTA no: sigue el silencio de AC-13.
      expect(conversar(previa, texto('ALTA'), apagados, despues(60_000))).toEqual({ conversacion: previa, respuestas: [], efecto: null, apagado: true });
    });

    it('ALTA con los avisos de la privada apagados: se guarda igual y se le dice', () => {
      const alta = conversar(CONVERSACION_NUEVA, texto('alta'), [t('a', { avisosActivos: false })], AHORA);
      expect(alta.efecto).toMatchObject({ acepta: true });
      expect(cuerpo(alta.respuestas[0])).toBe(`${TEXTO.alta}\n\nTu privada por ahora no manda avisos.`);
    });
  });
});

describe('respuestas de "Ver lo que debo" (guion b03)', () => {
  const a = t('a', { privadaNombre: 'Demo Norte', unidad: 'CR-114' });
  const base: AdeudoBot = { variante: 'debe', totalCentavos: 0, conceptos: [], siguiente: null, venceEl: '2026-12-15', ultimoDia: '2026-12-24' };
  const tag = (n: string, desde: string, hasta: string, c: number) => ({ tag: `TAG ${n}`, desdeMes: desde, hastaMes: hasta, importeCentavos: c });

  it('por vencer: «Por vencer:», un bloque por TAG, total, fechas del aviso y [Pagar $X] [Menú]; no dice «estás al corriente»', () => {
    const r = respuestasAdeudo(a, true, { ...base, variante: 'por_vencer', totalCentavos: 60000, conceptos: [tag('00051290', '2026-12', '2026-12', 30000), tag('00042210', '2026-12', '2026-12', 30000)] });
    expect(r).toEqual([{
      tipo: 'botones',
      texto: '*Demo Norte · CR-114*\n\nPor vencer:\n*TAG 00051290*\ndic 2026 · $300.00\n\n*TAG 00042210*\ndic 2026 · $300.00\n\n*Total: $600.00*\nVence el *mar 15 dic*. Puedes pagar hasta el jue 24 dic.',
      botones: [{ id: OPCION.pagar, titulo: 'Pagar $600.00' }, { id: OPCION.menu, titulo: 'Menú' }],
    }]);
    expect(cuerpo(r[0])).not.toMatch(/al corriente/i);
  });

  it('debe (TAGs y la cuota de la casa): bloques, total y «todo lo que debes»', () => {
    const r = respuestasAdeudo(a, false, { ...base, totalCentavos: 2088000, conceptos: [tag('10000001', '2026-11', '2026-12', 1800000), { tag: null, desdeMes: '2026-12', hastaMes: '2026-12', importeCentavos: 288000 }] });
    expect(r).toEqual([{
      tipo: 'botones',
      texto: '*Demo Norte · CR-114*\n\n*TAG 10000001*\nnov 2026 a dic 2026 · $18,000.00\n\nCuota de la casa\ndic 2026 · $2,880.00\n\n*Total: $20,880.00*\nPor aquí se paga todo lo que debes.',
      botones: [{ id: OPCION.pagar, titulo: 'Pagar $20,880.00' }, { id: OPCION.menu, titulo: 'Menú' }],
    }]);
  });

  it('al corriente con lo del periodo: «Tu próximo pago es…» y [Adelantar $X]; ya pagado más allá: «Tu siguiente pago es <mes>» sin botón de pago', () => {
    const r = respuestasAdeudo(a, false, { ...base, variante: 'al_corriente', totalCentavos: 85000, conceptos: [{ tag: null, desdeMes: '2027-01', hastaMes: '2027-01', importeCentavos: 85000 }], venceEl: '2027-01-15' });
    expect(r).toEqual([{
      tipo: 'botones', texto: '*Demo Norte · CR-114*\n\nEstás al corriente.\n\nTu próximo pago es *ene 2027: $850.00*. Vence el vie 15 ene. Si quieres, lo puedes adelantar.',
      botones: [{ id: OPCION.pagar, titulo: 'Adelantar $850.00' }, { id: OPCION.menu, titulo: 'Menú' }],
    }]);
    expect(respuestasAdeudo(a, false, { ...base, variante: 'al_corriente', siguiente: '2027-02' })).toEqual([
      { tipo: 'botones', texto: '*Demo Norte · CR-114*\n\nEstás al corriente.\n\nTu siguiente pago es *feb 2027*.', botones: [{ id: OPCION.menu, titulo: 'Menú' }] },
    ]);
  });

  it('sin nada que cobrar: al corriente con [Menú]; sin poder calcular: el menú con el aviso', () => {
    expect(respuestasAdeudo(a, false, 'nada')).toEqual([{ tipo: 'botones', texto: '*Demo Norte · CR-114*\n\nEstás al corriente y no tienes pagos pendientes.', botones: [{ id: OPCION.menu, titulo: 'Menú' }] }]);
    expect(respuestasAdeudo(a, false, null)).toEqual([menu(a, false, TEXTO.sinSaldo)]);
  });

  it('el botón de pago: con el monto si cabe en 20 caracteres; si no, sin él', () => {
    expect([botonPago('Pagar', 123456789_00), botonPago('Pagar', 1234567_00), botonPago('Adelantar', 1234567_00), botonPago('Adelantar', 12345_00)].map((b) => b.titulo))
      .toEqual(['Pagar', 'Pagar $1,234,567.00', 'Adelantar pago', 'Adelantar $12,345.00']);
  });

  it('formatos', () => {
    expect([mesBot('2027-01'), diaBot('2026-12-15'), diaBot('2027-01-01'), pesosBot(5), pesosBot(-3), comando(' ÁLTA! ')]).toEqual(['ene 2027', 'mar 15 dic', 'vie 1 ene', '$0.05', '$0.00', 'alta']);
  });
});
