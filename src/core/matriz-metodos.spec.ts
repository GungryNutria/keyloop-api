import { ACCIONES, MATRIZ, nivel, puede, puedeAutorizar, puedeSolicitar, ROLES } from './matriz';
import { esMetodoCaja, METODOS, METODOS_CAJA, metodosDelCorte, validarConfigMetodos, verificarMetodoActivo } from './metodos-pago';

describe('matriz de permisos', () => {
  it('tiene todas las filas de la spec y 3 columnas cada una (sin operador, REQ-2)', () => {
    expect(ACCIONES).toHaveLength(53);
    for (const a of ACCIONES) expect(MATRIZ[a]).toHaveLength(3);
    expect(ROLES).toEqual(['cajero', 'supervisor', 'administrador']);
    expect(ACCIONES.filter((a) => a.startsWith('plataforma.'))).toEqual([]);
  });

  it('035: solo el administrador aprueba lo que él mismo solicita; supervisor y cajero siguen con la regla de dos personas', () => {
    expect(ROLES.filter((r) => puede('solicitud.autoaprobar', r))).toEqual(['administrador']);
  });

  it('REQ-3: solo el administrador da de alta privadas', () => {
    expect(ROLES.filter((r) => puede('privada.alta', r))).toEqual(['administrador']);
  });

  it('003/REQ-16: la lista de titulares sin teléfono es del supervisor y el administrador', () => {
    expect(ROLES.filter((r) => puede('reporte.sinTelefono', r))).toEqual(['supervisor', 'administrador']);
  });

  it('004/R-6: la nota del titular la escriben los tres roles', () => {
    expect(ROLES.filter((r) => puede('titular.nota', r))).toEqual(['cajero', 'supervisor', 'administrador']);
  });

  it('021: el resumen de avisos por WhatsApp es del supervisor y el administrador', () => {
    expect(ROLES.filter((r) => puede('recordatorios.ver', r))).toEqual(['supervisor', 'administrador']);
  });

  it('020 F2 (T-4): la lista de pagos en línea y la resolución de sus alertas son del supervisor y el administrador', () => {
    expect(ROLES.filter((r) => puede('pago.ver', r))).toEqual(['supervisor', 'administrador']);
    expect(ROLES.filter((r) => puede('pago.resolverAlerta', r))).toEqual(['supervisor', 'administrador']);
  });

  it('045: los tres roles suben documentos y recaban firmas; los abren supervisor y administrador; los elimina el administrador', () => {
    expect(ROLES.filter((r) => puede('documento.firmar', r))).toEqual(['cajero', 'supervisor', 'administrador']);
    expect((['documento.subir', 'documento.abrir', 'documento.eliminar'] as const).map((a) => ROLES.filter((r) => puede(a, r)))).toEqual([['cajero', 'supervisor', 'administrador'], ['supervisor', 'administrador'], ['administrador']]);
  });

  it('051: los tres roles abren los documentos del pre-registro que tienen tomado; en la ficha, el cajero sigue sin abrir', () => {
    expect(ROLES.filter((r) => puede('preRegistro.abrirDocumento', r))).toEqual(['cajero', 'supervisor', 'administrador']);
    expect(puede('documento.abrir', 'cajero')).toBe(false);
  });

  it('056: solo el administrador publica y retira avisos al equipo', () => {
    expect(ROLES.filter((r) => puede('aviso.administrar', r))).toEqual(['administrador']);
  });

  it('044: los tres roles capturan datos fiscales y cobran con factura; corregirlos y atender las facturas, supervisor y administrador', () => {
    for (const a of ['fiscales.capturar', 'ticket.marcarFactura'] as const) expect(ROLES.filter((r) => puede(a, r))).toEqual(['cajero', 'supervisor', 'administrador']);
    for (const a of ['fiscales.editar', 'factura.gestionar'] as const) expect(ROLES.filter((r) => puede(a, r))).toEqual(['supervisor', 'administrador']);
  });

  it('021: el consentimiento de avisos por WhatsApp lo marcan los tres roles', () => {
    expect(ROLES.filter((r) => puede('titular.avisos', r))).toEqual(['cajero', 'supervisor', 'administrador']);
  });

  it('005/R-1: solo el administrador cambia el tipo del titular', () => {
    expect(ROLES.filter((r) => puede('titular.convertir', r))).toEqual(['administrador']);
  });

  it('solo el administrador configura; el supervisor no', () => {
    expect(ROLES.filter((r) => puede('config.administrar', r))).toEqual(['administrador']);
    expect(ROLES.filter((r) => puede('usuarios.administrar', r))).toEqual(['administrador']);
  });

  it('anular un ticket: el cajero solicita, el supervisor autoriza, el administrador lo hace', () => {
    expect([nivel('ticket.anular', 'cajero'), nivel('ticket.anular', 'supervisor'), nivel('ticket.anular', 'administrador')]).toEqual([
      'solicita',
      'autoriza',
      'si',
    ]);
    expect(puedeSolicitar('ticket.anular', 'cajero')).toBe(true);
    // Spec 052: anular y cobrar de nuevo no pide autorización a nadie.
    expect(ROLES.map((r) => nivel('ticket.anularYCobrar', r))).toEqual(['si', 'si', 'si']);
    expect(puedeAutorizar('ticket.anular', 'cajero')).toBe(false);
    expect(puedeAutorizar('ticket.anular', 'supervisor')).toBe(true);
    expect(puedeAutorizar('ticket.anular', 'administrador')).toBe(true);
  });

  it('personal especial sin cobro: no para el cajero; la reposición la cobran los tres roles (003/REQ-26)', () => {
    expect(puede('titular.altaSinCobro', 'cajero')).toBe(false);
    expect(puede('titular.altaSinCobro', 'supervisor')).toBe(true);
    expect(ROLES.filter((r) => puede('tag.reponer', r))).toEqual(['cajero', 'supervisor', 'administrador']); // 003/REQ-26: la reposición ya no queda pendiente
    expect(nivel('tag.reponer', 'cajero')).toBe('si');
    expect(nivel('solicitud.autorizar', 'supervisor')).toBe('autoriza');
    expect(puede('solicitud.autorizar', 'cajero')).toBe(false);
  });

  it('cambio de modelo: privada activa y reportes por alcance', () => {
    expect(nivel('privada.elegir', 'cajero')).toBe('asignadas');
    expect(nivel('privada.elegir', 'administrador')).toBe('empresa');
    expect([nivel('reportes.ver', 'cajero'), nivel('reportes.ver', 'supervisor'), nivel('reportes.ver', 'administrador')]).toEqual(['turno', 'dia-mes', 'todo']);
    // Spec 012 (D-9, Q4): el reporte de cierre no lo ve el cajero; supervisor y administrador, con el YTD.
    expect(ROLES.map((r) => nivel('reporte.cierre', r))).toEqual(['no', 'si', 'si']);
    // Spec 014 (D-11): la proyección no la ve el cajero; supervisor y administrador sí ("Todas" solo el administrador).
    expect(ROLES.map((r) => nivel('reporte.proyeccion', r))).toEqual(['no', 'si', 'si']);
  });

  it('el supervisor no puede cambiar los métodos de pago (AC-118) y sí ver la bitácora', () => {
    expect(puede('config.administrar', 'supervisor')).toBe(false);
    expect(puede('bitacora.ver', 'supervisor')).toBe(true);
    expect(puede('bitacora.ver', 'cajero')).toBe(false);
  });

  it('solicitar incluye captura y "si"', () => {
    expect(puedeSolicitar('gasto.registrar', 'cajero')).toBe(true);
    expect(puedeSolicitar('ticket.cobrar', 'cajero')).toBe(true);
    expect(puedeSolicitar('config.administrar', 'cajero')).toBe(false);
  });
});

describe('métodos de pago por privada (REQ-124)', () => {
  it('AC-118: sin métodos activos o con una omisión desactivada se rechaza', () => {
    expect(validarConfigMetodos({ activos: [], omision: 'efectivo' })?.codigo).toBe('METODOS_INVALIDOS');
    expect(validarConfigMetodos({ activos: ['efectivo', 'tarjeta'], omision: 'transferencia' })?.codigo).toBe('METODOS_INVALIDOS');
    expect(validarConfigMetodos({ activos: ['efectivo', 'efectivo'], omision: 'efectivo' })?.codigo).toBe('METODOS_INVALIDOS');
    expect(validarConfigMetodos({ activos: ['cheque' as never], omision: 'cheque' as never })?.codigo).toBe('METODOS_INVALIDOS');
  });

  it('F1: Demo Norte (efectivo y tarjeta, omisión efectivo) y Demo Sur (los tres, omisión tarjeta) son válidos', () => {
    expect(validarConfigMetodos({ activos: ['efectivo', 'tarjeta'], omision: 'efectivo' })).toBeNull();
    expect(validarConfigMetodos({ activos: ['efectivo', 'tarjeta', 'transferencia'], omision: 'tarjeta' })).toBeNull();
  });

  it('AC-36: un método desactivado se rechaza con METODO_INACTIVO', () => {
    expect(() => verificarMetodoActivo('efectivo', ['efectivo', 'tarjeta'])).not.toThrow();
    expect(() => verificarMetodoActivo('transferencia', ['efectivo', 'tarjeta'])).toThrow(/no está activo/);
  });

  it('AC-29: el corte muestra los activos aunque vayan en cero y los desactivados con tickets', () => {
    expect(metodosDelCorte(['efectivo', 'tarjeta'], ['efectivo', 'transferencia'])).toEqual(['efectivo', 'tarjeta', 'transferencia']);
    expect(metodosDelCorte(['efectivo', 'tarjeta'], [])).toEqual(['efectivo', 'tarjeta']);
  });

  it('spec 020 F2 (AC-22): en_linea es método de ticket pero no de la caja; la privada no puede configurarlo', () => {
    expect(METODOS).toEqual(['efectivo', 'tarjeta', 'transferencia', 'en_linea']);
    expect(METODOS_CAJA).toEqual(['efectivo', 'tarjeta', 'transferencia']);
    expect(esMetodoCaja('en_linea')).toBe(false);
    expect(esMetodoCaja('tarjeta')).toBe(true);
    // Discriminante: con la validación contra METODOS (que ya trae en_linea) estas dos pasarían.
    expect(validarConfigMetodos({ activos: ['efectivo', 'en_linea'], omision: 'efectivo' })?.codigo).toBe('METODOS_INVALIDOS');
    expect(validarConfigMetodos({ activos: ['en_linea'], omision: 'en_linea' })?.codigo).toBe('METODOS_INVALIDOS');
    expect(() => verificarMetodoActivo('en_linea', ['efectivo', 'tarjeta', 'transferencia'])).toThrow(/no está activo/);
  });

  it('spec 020 F2: el corte muestra en_linea solo si hubo tickets (nunca está activo), al final del orden fijo', () => {
    expect(metodosDelCorte(['efectivo', 'tarjeta', 'transferencia'], [])).toEqual(['efectivo', 'tarjeta', 'transferencia']);
    expect(metodosDelCorte(['tarjeta', 'efectivo'], ['en_linea', 'efectivo'])).toEqual(['efectivo', 'tarjeta', 'en_linea']);
  });
});

describe('spec 019: solicitar una suspensión', () => {
  it('los tres roles la solicitan y ninguno la autoriza con esta acción (la aprueba otra persona con solicitud.autorizar)', () => {
    expect(ROLES.map((r) => nivel('tag.suspender', r))).toEqual(['solicita', 'solicita', 'solicita']);
    expect(ROLES.filter((r) => puedeAutorizar('tag.suspender', r))).toEqual([]);
    expect(ROLES.filter((r) => puedeSolicitar('tag.suspender', r))).toEqual(['cajero', 'supervisor', 'administrador']);
  });
});
