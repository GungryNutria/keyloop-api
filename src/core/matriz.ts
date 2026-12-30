export type Rol = 'cajero' | 'supervisor' | 'administrador';

/**
 * Qué puede hacer cada rol en una acción:
 * `no` no participa; `si` la hace; `captura`, `solicita` y `autoriza` son los pasos de la regla de dos personas;
 * `asignadas`, `empresa`, `turno`, `dia-mes` y `todo` son alcances.
 */
export type Nivel = 'no' | 'si' | 'captura' | 'solicita' | 'autoriza' | 'asignadas' | 'empresa' | 'turno' | 'dia-mes' | 'todo';

type Fila = readonly [cajero: Nivel, supervisor: Nivel, administrador: Nivel];

/** Única fuente de la matriz de permisos (spec 001, §Matriz). Cada endpoint declara el id de su acción. */
export const MATRIZ = {
  'ticket.cobrar': ['si', 'si', 'si'],
  'ticket.reimprimir': ['si', 'si', 'si'],
  'titular.alta': ['si', 'si', 'si'],
  'titular.altaSinCobro': ['no', 'si', 'si'],
  'reporte.sinCobro': ['no', 'si', 'si'],
  'reporte.sinTelefono': ['no', 'si', 'si'],
  'fiscales.capturar': ['si', 'si', 'si'],
  'fiscales.editar': ['no', 'si', 'si'],
  'ticket.marcarFactura': ['si', 'si', 'si'],
  'titular.editar': ['no', 'si', 'si'],
  // Completar un dato opcional que está vacío no cambia nada ya registrado: también lo hace el cajero (REQ-129).
  'titular.completar': ['si', 'si', 'si'],
  // La nota visible al cobrar la escribe también el cajero (spec 004, R-6).
  'titular.nota': ['si', 'si', 'si'],
  // Spec 021: el consentimiento de avisos por WhatsApp lo marca quien atiende en la caja (los tres roles); también el residente en su portal.
  'titular.avisos': ['si', 'si', 'si'],
  // Spec 031: sin código por WhatsApp, quien olvidó su contraseña del portal la recupera en la caja; la restablecen los tres roles.
  'titular.portal': ['si', 'si', 'si'],
  // Cambiar el tipo cambia lo que se cobra y quién entra: solo el administrador (spec 005, R-1).
  'titular.convertir': ['no', 'no', 'si'],
  'tag.estadoAdmin': ['no', 'si', 'si'],
  // Spec 019 (T-0 complementario, P1): toda suspensión es una solicitud, también la del supervisor o el administrador; la aprueba
  // otra persona con `solicitud.autorizar` y decide el reembolso (sale dinero). Spec 035: la del administrador nace aprobada y él
  // decide el reembolso en la misma llamada (`solicitud.autoaprobar`); la de un cajero o un supervisor sigue necesitando a otra persona.
  'tag.suspender': ['solicita', 'solicita', 'solicita'],
  'tag.reponer': ['si', 'si', 'si'],
  // Spec 036: reanudar un TAG o una casa suspendidos va dentro del cobro (el ticket los reactiva): los tres roles, como `ticket.cobrar`. El camino directo (`POST …/estado`) sigue con `tag.estadoAdmin`.
  'tag.reanudar': ['si', 'si', 'si'],
  // Con qué se aprueban y rechazan todas las solicitudes (anulación incluida); antes `tag.activarReposicion`.
  'solicitud.autorizar': ['no', 'autoriza', 'si'],
  // Spec 035 (R1, R4): lo que solicita un administrador nace aprobado, y puede aprobar o rechazar lo que él mismo pidió o cobró.
  // Supervisor y cajero siguen con la regla de dos personas (también en la base: políticas RLS de `solicitudes`).
  'solicitud.autoaprobar': ['no', 'no', 'si'],
  'cobranza.ver': ['si', 'si', 'si'],
  'ticket.anular': ['solicita', 'autoriza', 'si'],
  // Spec 052: «Anular y cobrar de nuevo» anula y cobra el sustituto en una sola operación, sin solicitud (con motivo): los tres roles, como `ticket.cobrar`.
  'ticket.anularYCobrar': ['si', 'si', 'si'],
  'descuento.catalogo': ['si', 'si', 'si'],
  // Spec 006 (R-4): todo cobro con descuento libre crea una solicitud `descuento_libre`, también el del administrador;
  // la aprueba o rechaza otra persona con `solicitud.autorizar`. Spec 035: la del administrador nace aprobada.
  'descuento.libre': ['solicita', 'solicita', 'solicita'],
  'marbete.asignar': ['si', 'si', 'si'],
  'marbete.reasignarBaja': ['no', 'si', 'si'],
  'gasto.registrar': ['captura', 'autoriza', 'si'],
  'gasto.cancelar': ['solicita', 'autoriza', 'si'],
  'turno.corte': ['si', 'si', 'si'],
  // Spec 053 (D6, D9): el cajero también cuenta y cierra, solo el día de hoy (lo limita `CierresService`); no ajusta ni ve el reporte de cierre.
  'cierre.dia': ['si', 'si', 'si'],
  'cierre.modificar': ['no', 'solicita', 'autoriza'],
  // Spec 057: corregir un corte ya cerrado, el último o uno anterior.
  'cierre.corregir': ['no', 'no', 'si'],
  'panel.exportar': ['no', 'si', 'si'],
  'privada.elegir': ['asignadas', 'asignadas', 'empresa'],
  'reportes.ver': ['turno', 'dia-mes', 'todo'],
  // Reporte de cierre (spec 012, D-9/Q4): el cajero no lo ve; supervisor y administrador ven DÍA, MTD y YTD.
  'reporte.cierre': ['no', 'si', 'si'],
  // Proyección de ingresos (spec 014, D-11): el cajero no la ve; "Todas" exige además nivel empresa en `privada.elegir` (admin).
  'reporte.proyeccion': ['no', 'si', 'si'],
  // Spec 021 (mockup 11): el resumen diario de los avisos por WhatsApp; el cajero no lo ve.
  'recordatorios.ver': ['no', 'si', 'si'],
  // Spec 020 F2, T-4: la lista «Pagos en línea» con sus alertas (§10 del T-0; el cajero no) y la resolución manual de una alerta.
  'pago.ver': ['no', 'si', 'si'],
  'pago.resolverAlerta': ['no', 'si', 'si'],
  // Spec 044: la bandeja de facturas (marcar hecha, rechazar, cancelada ante el SAT y exportar).
  'factura.gestionar': ['no', 'si', 'si'],
  // Spec 045: los tres roles suben documentos y ven que ya están; abrirlos (cada apertura queda registrada) y reemplazarlos, supervisor y administrador.
  'documento.subir': ['si', 'si', 'si'],
  'documento.abrir': ['no', 'si', 'si'],
  // Leer y recabar la firma del aviso y del reglamento, en pantalla o en papel. Los textos se publican con el código.
  'documento.firmar': ['si', 'si', 'si'],
  'documento.eliminar': ['no', 'no', 'si'],
  // Spec 051: abrir lo que la persona subió desde su celular, solo del pre-registro que esa sesión tiene tomado. No cambia `documento.abrir`.
  'preRegistro.abrirDocumento': ['si', 'si', 'si'],
  'inventario.gestionar': ['no', 'si', 'si'],
  // Spec 056 (E4): publicar y retirar avisos al equipo. Verlos y tocar «Entendido» es de los tres roles.
  'aviso.administrar': ['no', 'no', 'si'],
  'config.administrar': ['no', 'no', 'si'],
  'usuarios.administrar': ['no', 'no', 'si'],
  'bitacora.ver': ['no', 'si', 'si'],
  // Alta de privadas (spec 003, REQ-3): solo el administrador; no hay rol por encima.
  'privada.alta': ['no', 'no', 'si'],
} as const satisfies Record<string, Fila>;

export type Accion = keyof typeof MATRIZ;

const COLUMNA: Record<Rol, 0 | 1 | 2> = { cajero: 0, supervisor: 1, administrador: 2 };

export function nivel(accion: Accion, rol: Rol): Nivel {
  return MATRIZ[accion][COLUMNA[rol]];
}

/** Participa de alguna forma en la acción (cualquier nivel distinto de `no`). */
export function puede(accion: Accion, rol: Rol): boolean {
  return nivel(accion, rol) !== 'no';
}

/** Puede pedir la acción para que otro la autorice. */
export function puedeSolicitar(accion: Accion, rol: Rol): boolean {
  const n = nivel(accion, rol);
  return n === 'solicita' || n === 'captura' || n === 'si';
}

/** Puede aprobar o rechazar la solicitud de otro. */
export function puedeAutorizar(accion: Accion, rol: Rol): boolean {
  const n = nivel(accion, rol);
  return n === 'autoriza' || n === 'si';
}

export const ACCIONES = Object.keys(MATRIZ) as Accion[];
export const ROLES: readonly Rol[] = ['cajero', 'supervisor', 'administrador'];
