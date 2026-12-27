import { ContextoFrase, frase, tipoDeEntidad } from './historial.frases';

const ctx: ContextoFrase = { tags: new Map([['t1', '10000001']]), tickets: new Map([['k1', 40249]]), vehiculos: new Map([['v1', 'Auto ABC']]) };
const fila = (entidad: string, accion: string, extra: object = {}) => ({ entidad, entidadId: 't1', accion, antes: null, despues: null, motivo: null, ...extra });

describe('frases del historial (REQ-47)', () => {
  it.each([
    [fila('tag', 'crear', { despues: { numero: '10000777', reponeA: '10000002' } }), 'Reposición: 10000002 por 10000777'],
    [fila('tag', 'crear', { despues: { numero: '10000050' } }), 'Alta del TAG 10000050'],
    [fila('tag', 'sacar'), 'TAG 10000001: SACADO'],
    [fila('tag', 'reintegrar'), 'TAG 10000001: reintegrado'],
    [fila('tag', 'cancelar', { motivo: 'reposición' }), 'TAG 10000001: cancelado por reposición'],
    [fila('tag', 'reponer', { despues: { estadoAdmin: 'cancelado', reemplazadoPor: '10000777' } }), 'TAG 10000001: cancelado por reposición'],
    [fila('tag', 'activar'), 'TAG 10000001: activado'],
    [fila('tag', 'cancelar', { antes: { estadoAdmin: 'sacado' }, despues: { estadoAdmin: 'cancelado', motivoEstado: 'sacado' } }), 'TAG 10000001: cancelado (era SACADO)'],
    [fila('tag', 'reactivar', { antes: { estadoAdmin: 'cancelado' }, despues: { estadoAdmin: 'activo' } }), 'TAG 10000001: reactivado'],
    [fila('tag', 'revertir_reposicion', { despues: { estadoAdmin: 'activo', pagadoHasta: '2026-09' } }), 'TAG 10000001: vuelve a activo (se anuló la reposición)'],
    [fila('tag', 'cancelar', { motivo: 'Baja del titular: x' }), 'TAG 10000001: cancelado'],
    [fila('tag', 'regresar_pagado_hasta', { despues: { pagadoHasta: '2026-08' } }), 'TAG 10000001: pagado hasta regresado a 2026-08'],
    [fila('ticket', 'crear', { entidadId: 'k1' }), 'Ticket 40249 emitido'],
    [fila('ticket', 'crear', { entidadId: 'k1', despues: { folio: 40249, sustituyeA: { ticketId: 'k0', folio: 40240 } } }), 'Ticket 40249 emitido, sustituye al ticket 40240'],
    [fila('ticket', 'crear', { entidadId: 'k1', despues: { sustituyeA: { folio: 40240, saldoAplicadoCentavos: 0 } } }), 'Ticket 40249 emitido, sustituye al ticket 40240'],
    [fila('ticket', 'crear', { entidadId: 'k1', despues: { sustituyeA: { folio: 40240, saldoAplicadoCentavos: 30000, sobrante: { montoCentavos: 20000, metodo: 'transferencia' } } } }), 'Ticket 40249 emitido, sustituye al ticket 40240 y usa $300.00 de él; se devolvieron $200.00 por transferencia'],
    [fila('ticket', 'anular', { entidadId: 'otro', despues: { folio: 7 } }), 'Ticket 7 anulado'],
    [fila('ticket', 'anular', { entidadId: 'k1', despues: { devolucion: { montoCentavos: 4000, metodo: 'efectivo' } } }), 'Ticket 40249 anulado, se devolvieron $40.00 en efectivo'],
    [fila('ticket', 'anular', { entidadId: 'k1', despues: { devolucion: { montoCentavos: 54000, metodo: 'transferencia' } } }), 'Ticket 40249 anulado, se devolvieron $540.00 por transferencia'],
    [fila('ticket', 'anular', { entidadId: 'k1', despues: { devolucion: { montoCentavos: 0, metodo: null } } }), 'Ticket 40249 anulado, sin devolución'],
    [fila('titular', 'editar', { despues: { nombre: 'x', razonSocial: 'y' } }), 'Cambio de datos: nombre, razón social'],
    [fila('titular', 'completar', { despues: { celular: '8710000001' } }), 'Dato completado: celular'],
    [fila('titular', 'completar', { despues: { puesto: 'docente' } }), 'Dato completado: puesto (Personal escolar)'],
    [fila('titular', 'editar', { antes: { puesto: 'docente', alumno: 'x' }, despues: { puesto: 'padre de familia', alumno: 'y' } }), 'Cambio de datos: puesto (Padre de familia), alumno'],
    [fila('titular', 'editar', { antes: { puesto: 'docente' }, despues: { puesto: null } }), 'Cambio de datos: puesto (sin dato)'],
    [fila('titular', 'nota', { antes: { nota: null }, despues: { nota: 'Paga con transferencia' } }), 'Nota actualizada'],
    [fila('titular', 'recordatorio_whatsapp', { despues: { tipo: 'vence', periodo: '2027-01', estado: 'enviado', intento: 1 } }), 'Aviso de vencimiento por WhatsApp enviado'],
    [fila('titular', 'recordatorio_whatsapp', { despues: { tipo: 'plazo', periodo: '2027-01', estado: 'fallido', intento: 2 } }), 'Aviso de último día por WhatsApp: no se pudo enviar'],
    [fila('titular', 'recordatorio_whatsapp', { despues: { tipo: 'vence', periodo: '2027-01', estado: 'incierto', intento: 1 } }), 'Aviso de vencimiento por WhatsApp: sin confirmar'],
    [fila('titular', 'avisos_whatsapp', { antes: { acepta: false }, despues: { acepta: true, origen: 'caja' } }), 'Acepta avisos de pago por WhatsApp'],
    [fila('titular', 'activar_portal', { despues: { sinCodigo: true } }), 'Portal activado por el residente (sin código de verificación)'],
    [fila('titular', 'restablecer_portal', { despues: { cuentaId: 'c1', sesionesCerradas: 2 } }), 'Portal restablecido en la caja: contraseña y sesiones borradas'],
    [fila('titular', 'avisos_whatsapp', { antes: { acepta: true }, despues: { acepta: false, origen: 'portal' } }), 'Ya no recibe avisos de pago por WhatsApp'],
    [fila('titular', 'convertir', { antes: { tipo: 'residente' }, despues: { tipo: 'personal_especial' }, motivo: 'x' }), 'Cambio de tipo: Residente → Personal especial'],
    [fila('titular', 'convertir', { antes: { tipo: 'otro' }, despues: { tipo: 'visita_programada' } }), 'Cambio de tipo: otro → Visita programada'],
    [fila('tag', 'convertir', { despues: { sinCobro: true } }), 'TAG 10000001: deja de cobrarse por cambio de tipo'],
    [fila('tag', 'convertir', { despues: { sinCobro: false } }), 'TAG 10000001: vuelve a cobrarse por cambio de tipo'],
    [fila('tag', 'importar_sin_cobro', { despues: { numero: '10000001', sinCobro: true } }), 'TAG 10000001: deja de cobrarse por la importación'],
    [fila('vehiculo', 'crear', { despues: { marcaModelo: 'Auto', placas: null } }), 'Vehículo agregado: Auto'],
    [fila('vehiculo', 'editar', { entidadId: 'v1' }), 'Cambio de vehículo Auto ABC'],
    [fila('documento', 'abrir'), 'Documento abierto'],
    [fila('tag', 'suspender', { despues: { suspendidoDesde: '2026-12' } }), 'TAG 10000001: suspendido'],
    [fila('tag', 'suspender', { despues: { suspendidoDesde: '2026-12', unidadId: 'u1', clave: 'NOR-A-101' } }), 'TAG 10000001: suspendido (casa NOR-A-101)'],
    [fila('tag', 'suspender', { despues: { suspendidoDesde: '2026-12', unidadId: 'u1' } }), 'TAG 10000001: suspendido (por su casa)'],
    [fila('tag', 'reanudar', { despues: { suspendidoDesde: null, pagadoHasta: '2026-11' } }), 'TAG 10000001: reanudado, pagado hasta 2026-11'],
    [fila('tag', 'reanudar', { despues: { suspendidoDesde: null, unidadId: 'u1' } }), 'TAG 10000001: reanudado (por su casa)'],
    [fila('tag', 'reanudar', { despues: { suspendidoDesde: null, pagadoHasta: '2026-12', causa: 'mes_pagado' } }), 'TAG 10000001: reanudado sin cobro, pagado hasta dic 2026'],
    [fila('tag', 'reanudar', { despues: { suspendidoDesde: null, pagadoHasta: '2026-12', causa: 'mes_pagado', clave: 'UNO-A-101' } }), 'TAG 10000001: reanudado sin cobro (casa UNO-A-101), pagado hasta dic 2026'],
    [fila('tag', 'solicitar_suspension', { despues: { solicitudId: 's1' }, motivo: 'Se mudó' }), 'TAG 10000001: suspensión solicitada'],
    [fila('tag', 'solicitar_suspension', { despues: { solicitudId: 's1', unidadId: 'u1', clave: 'NOR-A-101' } }), 'TAG 10000001: suspensión solicitada (casa NOR-A-101)'],
    [fila('tag', 'rechazar_suspension', { despues: { solicitudId: 's1' }, motivo: 'No procede' }), 'TAG 10000001: solicitud de suspensión rechazada'],
    [fila('tag', 'rechazar_suspension', { despues: { solicitudId: 's1', unidadId: 'u1', clave: 'NOR-A-101' } }), 'TAG 10000001: solicitud de suspensión rechazada (casa NOR-A-101)'],
    [fila('tag', 'reembolsar', { despues: { montoCentavos: 120_000, metodo: 'efectivo' } }), 'TAG 10000001: reembolso de $1,200.00 en efectivo'],
    [fila('tag', 'reembolsar', { despues: { montoCentavos: 1_234_505, metodo: 'transferencia', unidadId: 'u1', clave: 'NOR-A-101' } }), 'TAG 10000001: reembolso de $12,345.05 en transferencia (casa NOR-A-101)'],
    [fila('tag', 'reembolsar', { despues: { montoCentavos: 'x', metodo: 'efectivo' } }), 'TAG 10000001: reembolso de $0.00 en efectivo'],
    [fila('tag', 'cosa_nueva'), 'TAG 10000001: cosa_nueva'],
  ])('%j', (f, esperado) => expect(frase(f, ctx)).toBe(esperado));

  it('clasifica las entidades por tipo de movimiento', () => {
    expect(['titular', 'vehiculo', 'tag', 'ticket', 'documento', 'solicitud'].map(tipoDeEntidad)).toEqual(['titular', 'titular', 'tags', 'tickets', 'documentos', null]);
  });
});
