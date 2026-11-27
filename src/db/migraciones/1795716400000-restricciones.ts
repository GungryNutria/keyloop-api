import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Escrita a mano: extensiones, llaves únicas y foráneas compuestas, CHECKs e índices que TypeORM no genera
 * (plan.md §Modelo de datos). Toda tabla operativa se apunta con (privada_id, id) para que un registro
 * no pueda referirse a otra privada ni a otra empresa.
 */
const OPERATIVAS = [
  'calles', 'tarifas', 'ciclos_escolares', 'descuentos', 'unidades', 'titulares', 'vehiculos', 'marbetes',
  'marbete_asignaciones', 'tags', 'datos_fiscales', 'tickets', 'ticket_renglones', 'solicitudes', 'turnos',
  'solicitudes_factura', 'panel_personas', 'cargas_panel', 'importaciones',
];

/** [tabla, columna, tabla referida]: llave foránea compuesta (privada_id, columna) → ref (privada_id, id). */
const REFERENCIAS: [string, string, string][] = [
  ['unidades', 'calle_id', 'calles'],
  ['titulares', 'unidad_id', 'unidades'],
  ['vehiculos', 'titular_id', 'titulares'],
  ['marbetes', 'vehiculo_id', 'vehiculos'],
  ['marbete_asignaciones', 'marbete_id', 'marbetes'],
  ['marbete_asignaciones', 'vehiculo_id', 'vehiculos'],
  ['tags', 'titular_id', 'titulares'],
  ['tags', 'unidad_id', 'unidades'],
  ['tags', 'vehiculo_id', 'vehiculos'],
  ['tags', 'repone_a_tag_id', 'tags'],
  ['datos_fiscales', 'titular_id', 'titulares'],
  ['tickets', 'titular_id', 'titulares'],
  ['tickets', 'turno_id', 'turnos'],
  ['tickets', 'tarifa_id', 'tarifas'],
  ['tickets', 'descuento_id', 'descuentos'],
  ['ticket_renglones', 'ticket_id', 'tickets'],
  ['ticket_renglones', 'tag_id', 'tags'],
  ['ticket_renglones', 'unidad_id', 'unidades'],
  ['ticket_renglones', 'ciclo_id', 'ciclos_escolares'],
  ['solicitudes', 'ticket_id', 'tickets'],
  ['solicitudes', 'tag_id', 'tags'],
  ['solicitudes_factura', 'ticket_id', 'tickets'],
  ['panel_personas', 'titular_id', 'titulares'],
  ['carga_panel_tags', 'carga_id', 'cargas_panel'],
  ['carga_panel_tags', 'tag_id', 'tags'],
];

/** [tabla, columna]: usuario de la misma empresa, (empresa_id, columna) → usuarios (empresa_id, id). */
const USUARIOS: [string, string][] = [
  ['tickets', 'cajero_id'],
  ['turnos', 'cajero_id'],
  ['solicitudes', 'solicitada_por'],
  ['cargas_panel', 'generada_por'],
  ['importaciones', 'creada_por'],
];

const lista = (...xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');

/** Restricciones simples: [tabla, nombre, expresión]. */
const CHECKS: [string, string, string][] = [
  ['privadas', 'metodos_pago', "cardinality(metodos_pago_activos) >= 1 AND metodos_pago_activos <@ ARRAY['efectivo','tarjeta','transferencia'] AND metodo_pago_omision = ANY(metodos_pago_activos)"],
  ['privadas', 'formato_ticket', `formato_ticket IN (${lista('carta', '80mm')})`],
  ['privadas', 'modalidad', "modalidad_cobro = 'por_tag'"],
  ['privadas', 'gracia_aviso', 'meses_gracia >= 0 AND dias_aviso >= 0'],
  ['usuarios', 'rol', `rol IN (${lista('operador', 'administrador', 'supervisor', 'cajero')})`],
  ['usuarios', 'rol_empresa', "(rol = 'operador') = (empresa_id IS NULL)"],
  ['series_folio', 'siguiente', 'siguiente >= 1'],
  ['tarifas', 'montos', 'mensual_residente >= 0 AND mensual_proveedor >= 0 AND mensual_personal_especial >= 0 AND ciclo_escolar >= 0 AND nuevo_tag >= 0 AND reposicion >= 0 AND porta_tag >= 0 AND iva_bp >= 0 AND anualidad_meses_cobrados BETWEEN 1 AND 12'],
  ['ciclos_escolares', 'fechas', 'fin >= inicio'],
  ['descuentos', 'tipo', `tipo IN (${lista('monto', 'porcentaje')}) AND valor >= 0 AND (tipo = 'monto' OR valor <= 10000)`],
  ['descuentos', 'aplica_a', `aplica_a IN (${lista('mensualidades', 'porta_tag', 'nuevo_tag', 'reposicion')})`],
  ['unidades', 'estado', `estado IN (${lista('activa', 'baja')})`],
  ['titulares', 'tipo', `tipo IN (${lista('residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial')})`],
  ['titulares', 'estado', `estado IN (${lista('activo', 'baja')})`],
  ['titulares', 'residente', "tipo <> 'residente' OR (unidad_id IS NOT NULL AND tenencia IS NOT NULL)"],
  ['titulares', 'tenencia', `tenencia IS NULL OR tenencia IN (${lista('propietario', 'inquilino')})`],
  ['marbetes', 'estado', `estado IN (${lista('disponible', 'asignado', 'baja')})`],
  ['tags', 'numero', "numero ~ '^[0-9]{8}$'"],
  ['tags', 'estado_admin', `estado_admin IN (${lista('activo', 'sacado', 'cancelado', 'pendiente_activar')})`],
  ['tags', 'avisado_estado', `avisado_estado IS NULL OR avisado_estado IN (${lista('OK', 'AVISAR', 'MOROSO', 'SUSPENDER', 'SIN_PAGO')})`],
  ['tags', 'mes_pagado', 'extract(day FROM pagado_hasta) = 1 AND (pagado_hasta_importado IS NULL OR extract(day FROM pagado_hasta_importado) = 1)'],
  ['tickets', 'estado', `estado IN (${lista('en_espera', 'vigente', 'anulado', 'descartado')})`],
  ['tickets', 'metodo', `metodo IN (${lista('efectivo', 'tarjeta', 'transferencia')})`],
  ['tickets', 'total_positivo', 'total_centavos > 0'],
  ['tickets', 'folio', "estado IN ('en_espera','descartado') OR folio IS NOT NULL"],
  ['ticket_renglones', 'tipo', `tipo IN (${lista('mensual', 'anual', 'ciclo', 'nuevo_tag', 'reposicion', 'porta_tag')})`],
  ['ticket_renglones', 'cantidad', 'cantidad > 0'],
  ['ticket_renglones', 'meses_dia_1', 'extract(day FROM desde_mes) = 1 AND extract(day FROM hasta_mes) = 1 AND extract(day FROM pagado_hasta_anterior) = 1'],
  ['solicitudes', 'tipo', `tipo IN (${lista('anulacion', 'descuento_libre', 'activacion_reposicion')})`],
  ['solicitudes', 'estado', `estado IN (${lista('pendiente', 'aprobada', 'rechazada')})`],
  ['solicitudes', 'resolucion', "(estado = 'pendiente') = (resuelta_por IS NULL)"],
  ['solicitudes', 'dos_personas', 'resuelta_por IS NULL OR (resuelta_por <> solicitada_por AND (registro_dinero_por IS NULL OR resuelta_por <> registro_dinero_por))'],
  ['solicitudes_factura', 'estado', `estado IN (${lista('pendiente', 'emitida', 'cancelada')})`],
  ['panel_personas', 'numeros', 'person_id BETWEEN 0 AND 9999999 AND numero_nombre BETWEEN 0 AND 99999 AND bloque >= 0'],
  ['importaciones', 'estado', `estado IN (${lista('vista_previa', 'confirmada', 'fallida')})`],
];

/** Índices y únicos: [nombre, SQL completo]. */
const INDICES: [string, string][] = [
  ['logos_empresa_uq', 'CREATE UNIQUE INDEX logos_empresa_uq ON logos (empresa_id) WHERE privada_id IS NULL'],
  ['logos_privada_uq', 'CREATE UNIQUE INDEX logos_privada_uq ON logos (privada_id) WHERE privada_id IS NOT NULL'],
  ['calles_nombre_uq', 'CREATE UNIQUE INDEX calles_nombre_uq ON calles (privada_id, nombre_norm)'],
  ['tarifas_version_uq', 'CREATE UNIQUE INDEX tarifas_version_uq ON tarifas (privada_id, vigente_desde)'],
  ['unidades_clave_uq', 'CREATE UNIQUE INDEX unidades_clave_uq ON unidades (privada_id, clave)'],
  ['unidades_busqueda_trgm', 'CREATE INDEX unidades_busqueda_trgm ON unidades USING gin (busqueda gin_trgm_ops)'],
  ['titulares_clave_externa_uq', 'CREATE UNIQUE INDEX titulares_clave_externa_uq ON titulares (privada_id, clave_externa)'],
  ['titulares_busqueda_trgm', 'CREATE INDEX titulares_busqueda_trgm ON titulares USING gin (busqueda gin_trgm_ops)'],
  ['vehiculos_placas', 'CREATE INDEX vehiculos_placas ON vehiculos (privada_id, placas_norm)'],
  ['marbetes_folio_uq', 'CREATE UNIQUE INDEX marbetes_folio_uq ON marbetes (privada_id, folio)'],
  ['marbetes_vehiculo_uq', 'CREATE UNIQUE INDEX marbetes_vehiculo_uq ON marbetes (privada_id, vehiculo_id) WHERE vehiculo_id IS NOT NULL'],
  ['tags_numero_uq', 'CREATE UNIQUE INDEX tags_numero_uq ON tags (privada_id, numero)'],
  ['tags_pagado_hasta', 'CREATE INDEX tags_pagado_hasta ON tags (privada_id, pagado_hasta)'],
  ['tags_numero_rev', 'CREATE INDEX tags_numero_rev ON tags (privada_id, numero_rev text_pattern_ops)'],
  ['tickets_folio_uq', 'CREATE UNIQUE INDEX tickets_folio_uq ON tickets (privada_id, folio)'],
  ['tickets_idempotencia_uq', 'CREATE UNIQUE INDEX tickets_idempotencia_uq ON tickets (privada_id, idempotency_key)'],
  ['tickets_titular', 'CREATE INDEX tickets_titular ON tickets (privada_id, titular_id)'],
  ['tickets_turno', 'CREATE INDEX tickets_turno ON tickets (privada_id, turno_id)'],
  ['renglones_tag_hasta', 'CREATE INDEX renglones_tag_hasta ON ticket_renglones (privada_id, tag_id, hasta_mes)'],
  ['turnos_abierto_uq', 'CREATE UNIQUE INDEX turnos_abierto_uq ON turnos (privada_id, cajero_id) WHERE cerrado_en IS NULL'],
  ['solicitudes_factura_ticket_uq', 'CREATE UNIQUE INDEX solicitudes_factura_ticket_uq ON solicitudes_factura (ticket_id)'],
  ['panel_person_id_uq', 'CREATE UNIQUE INDEX panel_person_id_uq ON panel_personas (privada_id, person_id)'],
  ['panel_bloque_uq', 'CREATE UNIQUE INDEX panel_bloque_uq ON panel_personas (privada_id, titular_id, bloque)'],
  ['bitacora_entidad', 'CREATE INDEX bitacora_entidad ON bitacora (privada_id, entidad, entidad_id, en)'],
];

export class Restricciones1795716400000 implements MigrationInterface {
  name = 'Restricciones1795716400000';

  public async up(q: QueryRunner): Promise<void> {
    for (const ext of ['pg_trgm', 'unaccent', 'btree_gist']) await q.query(`CREATE EXTENSION IF NOT EXISTS ${ext}`);

    await q.query('ALTER TABLE privadas ADD CONSTRAINT privadas_empresa_id_uq UNIQUE (empresa_id, id)');
    await q.query('ALTER TABLE privadas ADD CONSTRAINT privadas_empresa_fk FOREIGN KEY (empresa_id) REFERENCES empresas (id)');
    await q.query('ALTER TABLE usuarios ADD CONSTRAINT usuarios_empresa_fk FOREIGN KEY (empresa_id) REFERENCES empresas (id)');

    for (const t of OPERATIVAS) {
      await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_privada_id_uq UNIQUE (privada_id, id)`);
    }
    for (const t of [...OPERATIVAS, 'series_folio', 'carga_panel_tags']) {
      await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id)`);
    }
    // Tablas con privada_id opcional: la llave solo se comprueba cuando hay privada.
    for (const t of ['logos', 'bitacora']) {
      await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_empresa_fk FOREIGN KEY (empresa_id) REFERENCES empresas (id)`);
      await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id)`);
    }
    for (const [t, col, ref] of REFERENCIAS) {
      await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_${col}_fk FOREIGN KEY (privada_id, ${col}) REFERENCES ${ref} (privada_id, id)`);
    }

    await q.query('ALTER TABLE usuarios ADD CONSTRAINT usuarios_empresa_id_uq UNIQUE (empresa_id, id)');
    await q.query('ALTER TABLE usuario_privadas ADD CONSTRAINT usuario_privadas_usuario_fk FOREIGN KEY (empresa_id, usuario_id) REFERENCES usuarios (empresa_id, id) ON DELETE CASCADE');
    await q.query('ALTER TABLE usuario_privadas ADD CONSTRAINT usuario_privadas_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id)');
    await q.query('ALTER TABLE sesiones ADD CONSTRAINT sesiones_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE');
    await q.query('ALTER TABLE sesiones ADD CONSTRAINT sesiones_privada_fk FOREIGN KEY (privada_activa_id) REFERENCES privadas (id)');
    for (const [t, col] of USUARIOS) {
      await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_${col}_fk FOREIGN KEY (empresa_id, ${col}) REFERENCES usuarios (empresa_id, id)`);
    }

    for (const [t, nombre, expr] of CHECKS) await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_${nombre}_ck CHECK (${expr})`);
    for (const [, sql] of INDICES) await q.query(sql);

    // Dos ciclos escolares de una misma privada no se traslapan (REQ-95).
    await q.query(
      "ALTER TABLE ciclos_escolares ADD CONSTRAINT ciclos_traslape_ex EXCLUDE USING gist (privada_id WITH =, daterange(inicio, fin, '[]') WITH &&)",
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE ciclos_escolares DROP CONSTRAINT IF EXISTS ciclos_traslape_ex');
    for (const [nombre] of [...INDICES].reverse()) await q.query(`DROP INDEX IF EXISTS ${nombre}`);
    for (const [t, nombre] of [...CHECKS].reverse()) await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_${nombre}_ck`);
    for (const [t, col] of [...USUARIOS].reverse()) await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_${col}_fk`);
    for (const c of ['sesiones_privada_fk', 'sesiones_usuario_fk']) await q.query(`ALTER TABLE sesiones DROP CONSTRAINT IF EXISTS ${c}`);
    for (const c of ['usuario_privadas_privada_fk', 'usuario_privadas_usuario_fk']) await q.query(`ALTER TABLE usuario_privadas DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query('ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS usuarios_empresa_id_uq');
    for (const [t, col] of [...REFERENCIAS].reverse()) await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_${col}_fk`);
    for (const t of ['logos', 'bitacora']) {
      await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_privada_fk`);
      await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_empresa_fk`);
    }
    for (const t of [...OPERATIVAS, 'series_folio', 'carga_panel_tags']) await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_privada_fk`);
    for (const t of OPERATIVAS) await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_privada_id_uq`);
    await q.query('ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS usuarios_empresa_fk');
    await q.query('ALTER TABLE privadas DROP CONSTRAINT IF EXISTS privadas_empresa_fk');
    await q.query('ALTER TABLE privadas DROP CONSTRAINT IF EXISTS privadas_empresa_id_uq');
  }
}
