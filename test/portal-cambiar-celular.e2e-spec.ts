import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { CambiarCelular1797281400000 } from '../src/db/migraciones/1797281400000-cambiar-celular';
import { crearDs, esperarBloqueo, escenarioResidente } from './arnes';
import { ayudas, ApiPanel, CONTRASENA, R, V } from './sin-codigo';

/** SCRUM-84: al cambiar el celular en la caja, la cuenta del portal sigue a la persona. Datos solo sintéticos. */
describe('portal: cambiar el celular sin perder la cuenta', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let h!: ReturnType<typeof ayudas>;
  let caja!: ApiPanel;

  beforeAll(async () => {
    e = await escenarioResidente({ codigoModo: 'ninguno' });
    h = ayudas(e);
    caja = await h.panel('admin.demo');
  });
  afterAll(() => e.cerrar());

  const nuevo = () => h.celularNuevo('87184');
  /** Un residente con su cuenta del portal ya creada y una sesión abierta. */
  const conCuenta = async (celular = nuevo(), contrasena = CONTRASENA) => {
    const id = await e.nuevoResidente(celular, `Portal ${celular} ${Math.random()}`);
    const alta = await h.crear(celular, contrasena);
    expect(alta.status).toBe(200);
    return { id, celular, token: alta.body.token as string };
  };
  const cambiar = (id: string, celular: string, cuentaPortal?: 'conservar' | 'retirar', extra: object = {}) =>
    caja.patch(`${V}/titulares/${id}`, { celular, ...(cuentaPortal ? { cuentaPortal } : {}), ...extra });
  const cambio = async (id: string, celular: string, cuentaPortal: 'conservar' | 'retirar' = 'conservar') => {
    const r = await cambiar(id, celular, cuentaPortal);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return r.body.portalCambio as string;
  };
  const siguiente = async (celular: string) => (await e.api(undefined, h.nuevaIp()).post(`${R}/acceso/celular`, { celular })).body.siguiente as string;
  const entra = (celular: string, contrasena = CONTRASENA) => h.entrarComoResidente(celular, contrasena);
  const ven = async (celular: string, contrasena = CONTRASENA) => (((await entra(celular, contrasena)).body.titulares ?? []) as { id: string }[]).map((t) => t.id).sort();
  const cuenta = async (celular: string) => (await e.admin.query('SELECT id, hash FROM cuentas_residente WHERE celular = $1', [celular])).rows[0] as { id: string; hash: string } | undefined;
  const celularDe = async (id: string) => (await e.admin.query('SELECT celular FROM titulares WHERE id = $1', [id])).rows[0].celular as string;
  const sesiones = async (cuentaId: string) => (await e.admin.query('SELECT count(*)::int AS n FROM sesiones_residente WHERE cuenta_id = $1', [cuentaId])).rows[0].n as number;
  const bitacora = async (id: string) =>
    (await e.admin.query("SELECT despues FROM bitacora WHERE entidad = 'titular' AND entidad_id = $1 AND accion = 'cambiar_celular_portal' ORDER BY en, id", [id])).rows.map((x) => x.despues as Record<string, unknown>);
  /** Una cuenta que ya no es de ningún residente activo (como las que dejó la falla). */
  const huerfana = async (contrasena = 'clave-huerfana-1') => {
    const a = await conCuenta(nuevo(), contrasena);
    await e.admin.query("UPDATE titulares SET estado = 'baja', motivo_baja = 'prueba' WHERE id = $1", [a.id]);
    return a.celular;
  };

  let casaSur: string | undefined;
  /** Un residente de la otra privada: es como se comparte hoy un número, que dentro de una privada ya se rechaza (`CELULAR_EN_USO`). */
  const enSur = async (celular: string, nombre = 'En Sur') => {
    if (!casaSur) {
      const calle = (await e.admin.query("INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) SELECT empresa_id, id, 'Calle Sur 84', 'calle sur 84', 'S84' FROM privadas WHERE id = $1 RETURNING id", [h.ids.privadas.sur])).rows[0].id as string;
      casaSur = (await e.admin.query("INSERT INTO unidades (empresa_id, privada_id, calle_id, interior, clave, busqueda) SELECT empresa_id, privada_id, id, '1', 'S84-1', 's84 1' FROM calles WHERE id = $1 RETURNING id", [calle])).rows[0].id as string;
    }
    const r = await e.admin.query(
      "INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, celular) SELECT empresa_id, privada_id, 'residente', $3, lower($3), id, $2 FROM unidades WHERE id = $1 RETURNING id",
      [casaSur, celular, nombre],
    );
    return r.rows[0].id as string;
  };

  it('AC-1 y AC-7: la misma persona entra con el nuevo y su contraseña; el anterior queda sin registrar, sus sesiones dan 401 y no se repiten los términos', async () => {
    const a = await conCuenta();
    const antes = await cuenta(a.celular);
    expect((await caja.put(`${V}/titulares/${a.id}/avisos-whatsapp`, { acepta: true })).body.avisosWhatsapp?.acepta).toBe(true);
    const b = nuevo();
    const r = await cambiar(a.id, b, 'conservar');
    expect([r.status, r.body.portalCambio, r.body.avisosWhatsapp.acepta, typeof r.body.portal.activadoEn]).toEqual([200, 'movida', false, 'string']);
    expect((await h.yo(a.token)).body.codigo).toBe('NO_AUTENTICADO');
    expect([await siguiente(a.celular), await siguiente(b)]).toEqual(['no_registrado', 'contrasena']);
    const s = await entra(b);
    expect([s.status, s.body.terminos.aceptado, s.body.avisoPrivacidad.aceptado]).toEqual([200, true, true]);
    expect(await cuenta(b)).toEqual(antes);
    const [entrada] = await bitacora(a.id);
    expect(entrada).toEqual({ decision: 'conservar', resultado: 'movida', cuentaId: antes?.id, cuentaAnteriorId: antes?.id, sesionesCerradas: 1 });
    const historial = await caja.get(`${V}/titulares/${a.id}/historial`);
    expect(JSON.stringify(historial.body)).toContain('entra con el número nuevo');
    // A → B → A
    expect(await cambio(a.id, a.celular)).toBe('movida');
    expect((await entra(a.celular)).status).toBe(200);
  });

  it('AC-5: sin la respuesta, 422 y nada cambia; editar otro dato o repetir el número no la pide', async () => {
    const a = await conCuenta();
    const b = nuevo();
    const r = await cambiar(a.id, b, undefined, { nombre: 'Otro Nombre' });
    expect([r.status, r.body.codigo, r.body.mensaje, r.body.campos?.[0]?.campo]).toEqual([422, 'CUENTA_PORTAL_SIN_DECIDIR', 'Indica si es la misma persona.', 'cuentaPortal']);
    expect(await celularDe(a.id)).toBe(a.celular);
    expect((await h.yo(a.token)).status).toBe(200);
    expect((await caja.get(`${V}/titulares/${a.id}`)).body.nombre).not.toBe('Otro Nombre');
    for (const cuerpo of [{ nombre: 'Otro Nombre' }, { celular: a.celular }]) {
      const ok = await caja.patch(`${V}/titulares/${a.id}`, cuerpo);
      expect([ok.status, ok.body.portalCambio]).toEqual([200, undefined]);
    }
    expect((await cambiar(a.id, b, 'otra' as never)).status).toBe(400);
    // Sin cuenta en el anterior no se pregunta
    const sin = await e.nuevoResidente(nuevo());
    const libre = await cambiar(sin, nuevo());
    expect([libre.status, libre.body.portalCambio]).toEqual([200, 'sin_cuenta']);
    expect(await bitacora(sin)).toEqual([]);
  });

  it('AC-4: si el número estaba mal, la contraseña anterior no abre el nuevo', async () => {
    const a = await conCuenta();
    const b = nuevo();
    expect(await cambio(a.id, b, 'retirar')).toBe('retirada');
    expect((await h.yo(a.token)).status).toBe(401);
    expect([await cuenta(a.celular), await cuenta(b)]).toEqual([undefined, undefined]);
    expect((await entra(b)).status).toBe(401);
    expect(await siguiente(b)).toBe('crear');
  });

  it('AC-2: número compartido: cuenta aparte con la misma contraseña, cada quien ve lo suyo; el otro ya no puede tomar su número', async () => {
    const a = await conCuenta();
    const otro = await e.nuevoResidente(a.celular, 'Segunda Casa');
    const vieja = (await cuenta(a.celular))!;
    const b = nuevo();
    expect(await cambio(a.id, b)).toBe('separada');
    expect((await cuenta(a.celular))?.id).toBe(vieja.id);
    expect((await cuenta(b))?.hash).toBe(vieja.hash);
    expect([await ven(b), await ven(a.celular)]).toEqual([[a.id], [otro]]);
    // Cuenta nueva: acepta de nuevo al entrar
    expect((await entra(b)).body.terminos.aceptado).toBe(false);
    const junto = await cambiar(otro, b, 'conservar');
    expect([junto.status, junto.body.codigo]).toEqual([409, 'CELULAR_EN_USO']);
    expect([await ven(b), await ven(a.celular)]).toEqual([[a.id], [otro]]);
  });

  it('AC-2: «otros titulares» incluye a los de una privada inactiva', async () => {
    const a = await conCuenta();
    await enSur(a.celular);
    await e.admin.query("UPDATE privadas SET estado = 'inactiva' WHERE id = $1", [h.ids.privadas.sur]);
    try {
      expect(await cambio(a.id, nuevo(), 'retirar')).toBe('retirada');
      expect(await cuenta(a.celular)).toBeDefined();
    } finally {
      await e.admin.query("UPDATE privadas SET estado = 'activa' WHERE id = $1", [h.ids.privadas.sur]);
    }
  });

  it('AC-3: si el nuevo ya tenía cuenta, no cambian su contraseña ni sus sesiones', async () => {
    const a = await conCuenta();
    const deSur = nuevo();
    const otro = await enSur(deSur, 'Ya Tenia Cuenta');
    const b = { id: otro, celular: deSur, token: (await h.crear(deSur, 'clave-del-otro-1')).body.token as string };
    const suya = (await cuenta(b.celular))!;
    expect(await cambio(a.id, b.celular)).toBe('ya_tenia');
    expect(await cuenta(b.celular)).toEqual(suya);
    expect((await h.yo(b.token)).status).toBe(200);
    expect((await h.yo(a.token)).status).toBe(401);
    expect((await entra(b.celular)).status).toBe(401);
    expect(await ven(b.celular, 'clave-del-otro-1')).toEqual([a.id, b.id].sort());
    expect(await cuenta(a.celular)).toBeUndefined();
  });

  it('una cuenta huérfana en el nuevo se elimina: nunca vale su contraseña', async () => {
    const libre = await huerfana();
    const a = await conCuenta();
    expect(await cambio(a.id, libre)).toBe('movida');
    expect((await entra(libre, 'clave-huerfana-1')).status).toBe(401);
    expect(await ven(libre)).toEqual([a.id]);
    // También cuando quien cambia no tenía cuenta
    const otra = await huerfana();
    const sin = await e.nuevoResidente(nuevo());
    expect((await cambiar(sin, otra)).body.portalCambio).toBe('sin_cuenta');
    expect(await cuenta(otra)).toBeUndefined();
  });

  it('AC-6: si algo falla, no cambian ni el titular ni la cuenta', async () => {
    const a = await conCuenta();
    const antes = await cuenta(a.celular);
    await e.admin.query(`CREATE FUNCTION falla_prueba() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.accion = 'cambiar_celular_portal' THEN RAISE EXCEPTION 'falla de prueba'; END IF; RETURN NEW; END $$`);
    await e.admin.query('CREATE TRIGGER falla_prueba BEFORE INSERT ON bitacora FOR EACH ROW EXECUTE FUNCTION falla_prueba()');
    try {
      expect((await cambiar(a.id, nuevo(), 'conservar')).status).toBe(500);
    } finally {
      await e.admin.query('DROP TRIGGER falla_prueba ON bitacora');
      await e.admin.query('DROP FUNCTION falla_prueba()');
    }
    expect(await celularDe(a.id)).toBe(a.celular);
    expect(await cuenta(a.celular)).toEqual(antes);
    expect((await h.yo(a.token)).status).toBe(200);
  });

  it('AC-9: la baja y la conversión no dejan cuentas sueltas; la que usa otra casa sigue intacta', async () => {
    const baja = (id: string) => caja.post(`${V}/titulares/${id}/baja`, { motivo: 'Se mudó' });
    const convertir = (id: string) => caja.post(`${V}/titulares/${id}/tipo`, { tipo: 'proveedor', motivo: 'Prueba' });
    for (const [accion, salir] of [['baja', baja], ['convertir', convertir]] as const) {
      const a = await conCuenta();
      const r = await salir(a.id);
      expect([accion, r.status]).toEqual([accion, 200]);
      expect([accion, await cuenta(a.celular)]).toEqual([accion, undefined]);
      expect((await h.yo(a.token)).status).toBe(401);
      expect((await bitacora(a.id)).map((x) => x.resultado)).toEqual(['retirada']);

      const c = await conCuenta();
      const otro = await e.nuevoResidente(c.celular, `Comparte ${accion}`);
      const antes = await cuenta(c.celular);
      expect((await salir(c.id)).status).toBe(200);
      expect(await cuenta(c.celular)).toEqual(antes);
      expect(await ven(c.celular)).toEqual([otro]);
    }
  });

  it('409 TITULAR_CAMBIO: si el número cambia mientras se guarda, no se pisa', async () => {
    const a = await conCuenta();
    const db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query('UPDATE titulares SET celular = $2 WHERE id = $1', [a.id, nuevo()]);
      const pendiente = caja.patch(`${V}/titulares/${a.id}`, { celular: a.celular }).then((r) => r);
      await esperarBloqueo(db);
      await db.query('COMMIT');
      const r = await pendiente;
      expect([r.status, r.body.codigo]).toEqual([409, 'TITULAR_CAMBIO']);
    } finally {
      await db.end();
    }
  });

  it('B7: un alta con el número anterior a la vez que el cambio no queda en la cuenta que se mueve: separada', async () => {
    const a = await conCuenta();
    const b = nuevo();
    const db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    try {
      await db.query('BEGIN');
      const alta = await db.query(
        `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, celular)
         SELECT empresa_id, privada_id, 'residente', 'Alta A La Vez 84', 'alta a la vez 84', unidad_id, $1 FROM titulares WHERE id = $2 RETURNING id`,
        [a.celular, h.ids.titulares.ana],
      );
      const pendiente = cambio(a.id, b);
      await esperarBloqueo(db);
      await db.query('COMMIT');
      expect(await pendiente).toBe('separada');
      expect(await ven(b)).toEqual([a.id]);
      expect(await ven(a.celular)).toEqual([alta.rows[0].id]);
    } finally {
      await db.end();
    }
  });

  it('convertir a otro tipo elimina la cuenta que era solo suya y regresarlo no la recupera; compartida, se queda', async () => {
    const unidadId = (await e.admin.query('SELECT unidad_id FROM titulares WHERE id = $1', [h.ids.titulares.ana])).rows[0].unidad_id as string;
    const convertir = (id: string, tipo: 'proveedor' | 'residente') => caja.post(`${V}/titulares/${id}/tipo`, { tipo, unidadId, motivo: 'Prueba' });
    const solo = await conCuenta();
    const ida = await convertir(solo.id, 'proveedor');
    expect([ida.status, ida.body.portalCambio, ida.body.portal]).toEqual([200, undefined, undefined]);
    expect(await cuenta(solo.celular)).toBeUndefined();
    const vuelta = await convertir(solo.id, 'residente');
    expect([vuelta.status, vuelta.body.portal]).toEqual([200, { activadoEn: null }]);
    expect(await siguiente(solo.celular)).toBe('crear');

    const a = await conCuenta();
    const otro = await enSur(a.celular, 'Comparte Tipo 84');
    expect((await convertir(a.id, 'proveedor')).status).toBe(200);
    expect(await ven(a.celular)).toEqual([otro]);
    expect((await convertir(a.id, 'residente')).status).toBe(200);
    expect(await ven(a.celular)).toEqual([a.id, otro].sort());
  });

  it.each(['conservar', 'retirar'] as const)('entrar mientras se cambia el número (%s) no deja sesión del anterior ni da 500', async (decision) => {
    const a = await conCuenta();
    await e.admin.query('DELETE FROM sesiones_residente');
    const id = (await cuenta(a.celular))!.id;
    const b = nuevo();
    const db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    try {
      // La caja a medio cambio: con el candado y la cuenta ya movida o eliminada, sin confirmar.
      await db.query('BEGIN');
      await db.query("SELECT pg_advisory_xact_lock(hashtext('cuenta:' || $1))", [a.celular]);
      await db.query('UPDATE titulares SET celular = $2 WHERE id = $1', [a.id, b]);
      await db.query('SELECT * FROM residente_cambiar_celular($1, $2, $3, $4)', [a.id, a.celular, b, decision === 'conservar']);
      const pendiente = entra(a.celular).then((r) => r);
      await esperarBloqueo(db);
      await db.query('COMMIT');
      const r = await pendiente;
      expect([r.status, r.body.codigo]).toEqual([401, 'SIN_TITULARES']);
      expect(await sesiones(id)).toBe(0);
    } finally {
      await db.end();
    }
  });

  it('a la vez que crear, restablecer, eliminar la cuenta, entrar, otro cambio y un intercambio: sin 500 ni cuentas sueltas en quien cambió', async () => {
    const sinErrores = async (pedidos: PromiseLike<{ status: number; body: unknown }>[]) => {
      const rs = await Promise.all(pedidos);
      expect(rs.filter((r) => r.status >= 500).map((r) => r.body)).toEqual([]);
      return rs;
    };
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      const a = await conCuenta();
      const b = nuevo();
      await sinErrores([cambiar(a.id, b, 'conservar'), h.crear(a.celular), h.crear(b)]);
      expect(await celularDe(a.id)).toBe(b);
      expect(await cuenta(a.celular)).toBeUndefined();

      const c = await conCuenta();
      await sinErrores([cambiar(c.id, nuevo(), 'conservar'), h.restablecer(caja, c.id), entra(c.celular)]);
      expect(await cuenta(c.celular)).toBeUndefined();

      const d = await conCuenta();
      await sinErrores([cambiar(d.id, nuevo(), 'conservar'), e.api(d.token, h.nuevaIp()).delete(`${R}/cuenta`), entra(d.celular)]);
      expect(await cuenta(d.celular)).toBeUndefined();

      const f = await conCuenta();
      const [x, y] = [nuevo(), nuevo()];
      const rs = await sinErrores([cambiar(f.id, x, 'conservar'), cambiar(f.id, y, 'conservar')]);
      expect(rs.map((r) => r.status).filter((s) => s === 200).length).toBeGreaterThan(0);
      const quedo = await celularDe(f.id);
      expect([await ven(quedo), await cuenta(f.celular)]).toEqual([[f.id], undefined]);

      const g = await conCuenta(nuevo(), 'clave-de-g-123');
      const i = await conCuenta(nuevo(), 'clave-de-i-123');
      const cruzados = await sinErrores([cambiar(g.id, i.celular, 'conservar'), cambiar(i.id, g.celular, 'conservar')]);
      expect(cruzados.map((r) => r.status)).toEqual([409, 409]);
      expect([await celularDe(g.id), await celularDe(i.id)]).toEqual([g.celular, i.celular]);
    }
  });

  it('cambiar de casa y de número a la vez mueve las dos cosas', async () => {
    const a = await conCuenta();
    const [u] = (await e.admin.query('SELECT id FROM unidades WHERE privada_id = $1 AND id <> (SELECT unidad_id FROM titulares WHERE id = $2) LIMIT 1', [h.ids.privadas.norte, a.id])).rows;
    const b = nuevo();
    const r = await cambiar(a.id, b, 'conservar', { unidadId: u.id });
    expect([r.status, r.body.portalCambio, await celularDe(a.id)]).toEqual([200, 'movida', b]);
    expect(await ven(b)).toEqual([a.id]);
  });

  const ligas = async (id: string) =>
    (await e.admin.query('SELECT a.celular FROM cuentas_titulares l JOIN cuentas_residente a ON a.id = l.cuenta_id WHERE l.titular_id = $1', [id])).rows.map((x) => x.celular as string);

  it('la liga es por id: un alta se liga sola, el número estaba mal la quita y la baja también', async () => {
    const a = await conCuenta();
    const otro = await e.nuevoResidente(a.celular, 'Ligado Al Alta');
    expect([await ligas(a.id), await ligas(otro)]).toEqual([[a.celular], [a.celular]]);
    // La cuenta ve a sus ligados y no a quien solo tiene su celular.
    const tercero = await e.nuevoResidente(a.celular, 'Tercero');
    const sesion = (await entra(a.celular)).body.token as string;
    await e.admin.query('DELETE FROM cuentas_titulares WHERE titular_id = $1', [tercero]);
    expect(((await h.yo(sesion)).body.titulares as { id: string }[]).map((t) => t.id).sort()).toEqual([a.id, otro].sort());
    // Un cambio por fuera de la caja quita la liga: la cuenta deja de ver al titular.
    await e.admin.query('UPDATE titulares SET celular = $2 WHERE id = $1', [a.id, nuevo()]);
    expect(await ligas(a.id)).toEqual([]);
    expect(((await h.yo(sesion)).body.titulares as { id: string }[]).map((t) => t.id)).toEqual([otro]);
    await e.admin.query("UPDATE titulares SET estado = 'baja', motivo_baja = 'prueba' WHERE id = $1", [otro]);
    expect(await ligas(otro)).toEqual([]);
    const b = await conCuenta();
    expect(await cambio(b.id, nuevo(), 'retirar')).toBe('retirada');
    expect(await ligas(b.id)).toEqual([]);
  });

  it('quien se dio de alta a la vez que se creaba la cuenta queda ligado al entrar', async () => {
    const a = await conCuenta();
    await e.nuevoResidente(a.celular, 'Ya Ligado 84');
    await e.admin.query('DELETE FROM cuentas_titulares WHERE titular_id = $1', [a.id]);
    expect((await entra(a.celular)).status).toBe(200);
    expect(await ligas(a.id)).toEqual([a.celular]);
  });

  it('la app no puede leer ni escribir las ligas', async () => {
    const app = new Client({ connectionString: e.base.urlApp });
    await app.connect();
    try {
      for (const sql of ['SELECT 1 FROM cuentas_titulares', 'DELETE FROM cuentas_titulares']) await expect(app.query(sql)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await app.end();
    }
  });

  it('la migración se revierte y al repetirse vuelve a ligar las cuentas que ya había', async () => {
    const ds = crearDs(e.base.urlOwner);
    await ds.initialize();
    const qr = ds.createQueryRunner();
    try {
      const migracion = new CambiarCelular1797281400000();
      const contar = async () => Number((await e.admin.query('SELECT count(*) AS n FROM cuentas_titulares')).rows[0].n);
      const antes = await conCuenta();
      const hay = await contar();
      expect(hay).toBeGreaterThan(0);
      await qr.startTransaction();
      await migracion.down(qr);
      await migracion.up(qr);
      await qr.commitTransaction();
      expect(await ligas(antes.id)).toEqual([antes.celular]);
      await qr.startTransaction();
      await migracion.down(qr);
      expect((await qr.query("SELECT to_regprocedure('residente_cambiar_celular(uuid,text,text,boolean)') AS f"))[0].f).toBeNull();
      await migracion.up(qr);
      await qr.rollbackTransaction();
    } finally {
      await qr.release();
      await ds.destroy();
    }
  });

  const casaDe = async () => (await e.admin.query('SELECT unidad_id FROM titulares WHERE id = $1', [h.ids.titulares.ana])).rows[0].unidad_id as string;
  const sinDueno = async (celular: string) => {
    expect(await cuenta(celular)).toBeUndefined();
    expect((await entra(celular, 'clave-huerfana-1')).status).toBe(401);
    expect(await siguiente(celular)).toBe('crear');
  };

  it('B1: una cuenta suelta no se abre a quien dan de alta, completan o convierten con su número: se elimina', async () => {
    const unidadId = await casaDe();
    const alta = await huerfana();
    const creado = await caja.post(`${V}/titulares`, { tipo: 'residente', nombre: 'Luis Nuevo', celular: alta, unidadId });
    expect([creado.status, creado.body.codigo]).toEqual([201, undefined]);
    await sinDueno(alta);

    const completar = await huerfana();
    const sin = await e.nuevoResidente('0000000000', 'Sin Telefono 84');
    expect((await caja.post(`${V}/titulares/${sin}/completar`, { celular: completar })).status).toBe(200);
    await sinDueno(completar);

    const convertir = await huerfana();
    const proveedor = await caja.post(`${V}/titulares`, { tipo: 'proveedor', nombre: 'Proveedor 84', celular: convertir });
    expect([proveedor.status, proveedor.body.codigo]).toEqual([201, undefined]);
    expect(await cuenta(convertir)).toBeDefined();
    expect((await caja.post(`${V}/titulares/${proveedor.body.id}/tipo`, { tipo: 'residente', unidadId, motivo: 'Prueba' })).status).toBe(200);
    await sinDueno(convertir);
  });

  it('B1: entrar a una cuenta suelta no liga a quien hoy tiene su número', async () => {
    const a = await conCuenta();
    await e.admin.query('DELETE FROM cuentas_titulares WHERE titular_id = $1', [a.id]);
    const r = await entra(a.celular);
    expect([r.status, r.body.codigo]).toEqual([401, 'SIN_TITULARES']);
    expect(await ligas(a.id)).toEqual([]);
  });

  it('B2: si el número nuevo ya es de un vecino sin cuenta, la contraseña no se lleva; corregirlo no deja a nadie viendo al otro', async () => {
    const a = await conCuenta();
    const b = nuevo();
    const vecino = await enSur(b, 'Vecino 84');
    expect(await cambio(a.id, b)).toBe('retirada');
    expect([await cuenta(a.celular), await cuenta(b)]).toEqual([undefined, undefined]);
    expect((await entra(b)).status).toBe(401);
    const c = nuevo();
    expect(await cambio(a.id, c)).toBe('sin_cuenta');
    expect((await h.crear(b, 'clave-del-vecino-1')).status).toBe(200);
    expect(await ven(b, 'clave-del-vecino-1')).toEqual([vecino]);
    expect(await cuenta(c)).toBeUndefined();
  });

  it('B2: si el vecino crea su cuenta antes de corregir, «el número estaba mal» lo deja viendo solo lo suyo', async () => {
    const a = await conCuenta();
    const b = nuevo();
    const vecino = await enSur(b, 'Vecino Antes 84');
    expect(await cambio(a.id, b)).toBe('retirada');
    expect((await h.crear(b, 'clave-del-vecino-1')).status).toBe(200);
    const c = nuevo();
    expect(await cambio(a.id, c, 'retirar')).toBe('retirada');
    expect(await ven(b, 'clave-del-vecino-1')).toEqual([vecino]);
    expect(await cuenta(c)).toBeUndefined();
  });

  it('B2: con el número anterior compartido, la cuenta se queda para los otros y no se copia al número del vecino', async () => {
    const a = await conCuenta();
    const otro = await e.nuevoResidente(a.celular, 'Comparte 84');
    const b = nuevo();
    await enSur(b, 'Vecino Dos 84');
    expect(await cambio(a.id, b)).toBe('retirada');
    expect(await cuenta(b)).toBeUndefined();
    expect(await ven(a.celular)).toEqual([otro]);
  });

  it('R4: sin liga, el titular no tiene portal aunque su número tenga cuenta: ni se restablece ni se lleva la contraseña', async () => {
    const a = await conCuenta();
    const suelto = await e.nuevoResidente(a.celular, 'Sin Liga 84');
    await e.admin.query('DELETE FROM cuentas_titulares WHERE titular_id = $1', [suelto]);
    expect((await caja.get(`${V}/titulares/${suelto}`)).body.portal).toEqual({ activadoEn: null });
    const r = await h.restablecer(caja, suelto);
    expect([r.status, r.body.codigo]).toEqual([409, 'PORTAL_SIN_ACTIVAR']);
    const b = nuevo();
    const cambiado = await cambiar(suelto, b, 'conservar');
    // La cuenta del número anterior es de otros: no se lleva ni se toca.
    expect([cambiado.status, cambiado.body.portalCambio]).toEqual([200, 'retirada']);
    expect(await cuenta(b)).toBeUndefined();
    expect(await ven(a.celular)).toEqual([a.id]);
  });

  /** Otra transacción tiene la cuenta eliminada sin confirmar mientras llega `pedir`. */
  const mientrasSeElimina = async <R>(celular: string, pedir: () => PromiseLike<R>): Promise<R> => {
    const db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query('DELETE FROM cuentas_residente WHERE celular = $1', [celular]);
      const pendiente = Promise.resolve(pedir());
      await esperarBloqueo(db);
      await db.query('COMMIT');
      return await pendiente;
    } finally {
      await db.end();
    }
  };

  it('R1: un alta mientras se elimina la cuenta de ese número no da 500', async () => {
    const a = { celular: nuevo() };
    await enSur(a.celular, 'Con Cuenta En Sur');
    expect((await h.crear(a.celular)).status).toBe(200);
    const unidadId = await casaDe();
    const r = await mientrasSeElimina(a.celular, () => caja.post(`${V}/titulares`, { tipo: 'residente', nombre: 'Alta A La Vez', celular: a.celular, unidadId }));
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    expect(await ligas(r.body.id as string)).toEqual([]);
  });

  it('entrar mientras el alta elimina una cuenta suelta no da 500', async () => {
    const libre = await huerfana();
    const r = await mientrasSeElimina(libre, () => entra(libre, 'clave-huerfana-1'));
    expect([r.status, r.body.codigo]).toEqual([401, 'SIN_TITULARES']);
  });

  describe('AC-8: importar', () => {
    let n = 0;
    /** Un residente con su clave, como los que ya se importaron una vez. */
    const importado = async (celular: string, cuentaPortal = false) => {
      const id = cuentaPortal ? (await conCuenta(celular)).id : await e.nuevoResidente(celular, `Importado ${celular}`);
      const clave = `K84-${++n}`;
      await e.admin.query('UPDATE titulares SET clave_externa = $2 WHERE id = $1', [id, clave]);
      return { id, clave, celular };
    };
    const vistaPrevia = async (filas: string[][]) => {
      const libro = new ExcelJS.Workbook();
      const calles = libro.addWorksheet('Calles');
      [['nombre', 'clave_corta'], ['Calle Importada', 'IMP']].forEach((f) => calles.addRow(f));
      const hoja = libro.addWorksheet('Titulares');
      [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'interior'], ...filas.map((f) => [...f, 'Calle Importada', f[0]])].forEach((f) => hoja.addRow(f));
      const r = await caja.enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'celulares.xlsx');
      expect(r.status).toBeLessThan(300);
      return r.body as { id: string; advertencias: { motivo: string }[] };
    };
    const confirmar = (id: string) => caja.post(`${V}/importaciones/${id}/confirmar`);
    const fila = (t: { id: string; clave: string; celular: string }, celular: string) => [t.clave, 'residente', `Importado ${t.celular}`, celular];

    it('quien ya usa el portal conserva su número y se avisa; los demás cambian y una cuenta huérfana no les llega', async () => {
      const conPortal = await importado(nuevo(), true);
      const sin = await importado(nuevo());
      const libre = await huerfana();
      const otro = nuevo();
      const previa = await vistaPrevia([fila(conPortal, otro), fila(sin, libre)]);
      expect(previa.advertencias.filter((a) => a.motivo === 'Ya usa el portal: cambia su teléfono en su ficha.')).toHaveLength(1);
      expect((await confirmar(previa.id)).status).toBe(200);
      expect([await celularDe(conPortal.id), await celularDe(sin.id)]).toEqual([conPortal.celular, libre]);
      expect(await cuenta(conPortal.celular)).toBeDefined();
      expect(await cuenta(libre)).toBeUndefined();
    });

    it('B1: una persona nueva no recibe la cuenta suelta que tenía su número', async () => {
      const libre = await huerfana();
      const previa = await vistaPrevia([['K84-NUEVA', 'residente', 'Persona Nueva 84', libre]]);
      expect((await confirmar(previa.id)).status).toBe(200);
      await sinDueno(libre);
    });

    it('R4: importar a quien no está ligado no copia la contraseña de la cuenta de su número', async () => {
      const t = await importado(nuevo(), true);
      const suelto = await importado(nuevo());
      await e.admin.query('UPDATE titulares SET celular = $2 WHERE id = $1', [suelto.id, t.celular]);
      await e.admin.query('DELETE FROM cuentas_titulares WHERE titular_id = $1', [suelto.id]);
      const otro = nuevo();
      const previa = await vistaPrevia([fila(suelto, otro)]);
      expect((await confirmar(previa.id)).status).toBe(200);
      expect([await celularDe(suelto.id), await cuenta(otro)]).toEqual([otro, undefined]);
      expect(await ven(t.celular)).toEqual([t.id]);
    });

    it('quien activa el portal entre la vista previa y la confirmación también conserva su número, y su búsqueda', async () => {
      const t = await importado(nuevo());
      const otro = nuevo();
      const previa = await vistaPrevia([fila(t, otro)]);
      expect((await h.crear(t.celular)).status).toBe(200);
      expect((await confirmar(previa.id)).status).toBe(200);
      expect(await celularDe(t.id)).toBe(t.celular);
      const { busqueda } = (await e.admin.query('SELECT busqueda FROM titulares WHERE id = $1', [t.id])).rows[0];
      expect([busqueda.includes(t.celular), busqueda.includes(otro)]).toEqual([true, false]);
      expect(await ven(t.celular)).toEqual([t.id]);
    });
  });
});
