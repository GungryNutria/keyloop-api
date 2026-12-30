/** Frases del historial del titular (REQ-47): se arman en el servidor para que la web y el API digan lo mismo. */

export type TipoMovimiento = 'titular' | 'tags' | 'tickets' | 'documentos';

export interface FilaBitacora {
  entidad: string;
  entidadId: string;
  accion: string;
  antes: unknown;
  despues: unknown;
  motivo: string | null;
}

/** Lo que la bitácora no guarda en cada fila: el número del TAG, el folio del ticket y el vehículo, por id. */
export interface ContextoFrase {
  tags: Map<string, string>;
  tickets: Map<string, number | null>;
  vehiculos: Map<string, string>;
}

const CAMPOS: Record<string, string> = {
  nombre: 'nombre', celular: 'celular', correo: 'correo', tenencia: 'tenencia', razonSocial: 'razón social', conFactura: 'factura', escuela: 'escuela',
  puesto: 'puesto', alumno: 'alumno', nivel: 'nivel', dependenciaMotivo: 'dependencia', comentarios: 'comentarios', unidadId: 'unidad',
  marcaModelo: 'marca o modelo', placas: 'placas', vehiculoId: 'vehículo',
};

const objeto = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {});
const texto = (x: unknown): string => (typeof x === 'string' || typeof x === 'number' ? String(x) : '');
const PUESTOS: Record<string, string> = { 'padre de familia': 'Padre de familia', docente: 'Personal escolar' };
/** Los campos cambiados. El puesto lleva su valor (spec 028): decide si el switch de acceso de padres alcanza al titular. */
const campos = (x: unknown): string =>
  Object.entries(objeto(x)).map(([k, v]) => (k === 'puesto' ? `puesto (${PUESTOS[texto(v)] ?? 'sin dato'})` : CAMPOS[k] ?? k)).join(', ');
const TIPOS: Record<string, string> = { residente: 'Residente', proveedor: 'Proveedor', escolar: 'Escolar', visita_programada: 'Visita programada', personal_especial: 'Personal especial' };
const tipo = (x: unknown): string => TIPOS[texto(x)] ?? texto(x);
/** `2026-12` → `dic 2026` (como los avisos del cobro). */
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const mesCorto = (m: string): string => (/^\d{4}-\d{2}$/.test(m) ? `${MESES_CORTOS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : m);
const porCasa = (d: Record<string, unknown>): string => (texto(d.clave) ? ` (casa ${texto(d.clave)})` : d.unidadId ? ' (por su casa)' : '');
/** "$1,200.00" (centavos no negativos). */
const pesos = (x: unknown): string => {
  const c = typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : 0;
  return `$${Math.floor(c / 100).toLocaleString('en-US')}.${String(c % 100).padStart(2, '0')}`;
};

const CLASES: Record<string, string> = { ine: 'INE', comprobante_domicilio: 'comprobante de domicilio', contrato_arrendamiento: 'contrato de arrendamiento', adicional: 'archivo adicional', aviso_privacidad: 'aviso de privacidad firmado', reglamento: 'reglamento firmado' };
const POR_FIRMAR: Record<string, string> = { aviso_privacidad: 'aviso de privacidad', reglamento: 'reglamento' };
const clase = (d: Record<string, unknown>): string => (CLASES[texto(d.clase)] ? `: ${CLASES[texto(d.clase)]}` : '');
const FORMA_DEVOLUCION: Record<string, string> = { efectivo: 'en efectivo', transferencia: 'por transferencia' };
const RECORDATORIO: Record<string, string> = { enviado: ' enviado', fallido: ': no se pudo enviar', incierto: ': sin confirmar' };

export function tipoDeEntidad(entidad: string): TipoMovimiento | null {
  switch (entidad) {
    case 'titular': case 'vehiculo': return 'titular';
    case 'tag': return 'tags';
    case 'ticket': return 'tickets';
    case 'documento': return 'documentos';
    default: return null;
  }
}

const CAMBIO_PORTAL: Record<string, string> = {
  movida: 'Portal: entra con el número nuevo y su misma contraseña; sesiones cerradas',
  separada: 'Portal: cuenta aparte para el número nuevo, con la misma contraseña',
  ya_tenia: 'Portal: el número nuevo ya tenía cuenta; entra con la contraseña de esa cuenta',
  retirada: 'Portal: se retiró el acceso con el número anterior',
};

export function frase(f: FilaBitacora, c: ContextoFrase): string {
  const antes = objeto(f.antes);
  const despues = objeto(f.despues);
  switch (`${f.entidad}/${f.accion}`) {
    case 'titular/crear': return 'Alta del titular';
    case 'titular/editar': return `Cambio de datos: ${campos(f.despues)}`;
    case 'titular/completar': return `Dato completado: ${campos(f.despues)}`;
    case 'titular/baja': return 'Baja del titular';
    case 'titular/nota': return 'Nota actualizada';
    case 'titular/agregar_fiscales': return 'Datos de facturación agregados'; // spec 044
    case 'titular/corregir_fiscales': return 'Datos de facturación corregidos';
    // Spec 021: el consentimiento de avisos de pago por WhatsApp (caja o portal; el autor dice quién).
    // Spec 021: cada aviso que mandó la tarea de recordatorios (autor "Sistema"), con cómo terminó.
    case 'titular/recordatorio_whatsapp': return `${despues.tipo === 'plazo' ? 'Aviso de último día' : 'Aviso de vencimiento'} por WhatsApp${RECORDATORIO[texto(despues.estado)] ?? ''}`;
    case 'titular/avisos_whatsapp': return despues.acepta ? 'Acepta avisos de pago por WhatsApp' : 'Ya no recibe avisos de pago por WhatsApp';
    // Spec 031: sin código por WhatsApp, el residente crea su contraseña solo y la caja la restablece.
    case 'titular/activar_portal': return despues.sinCodigo ? 'Portal activado por el residente (sin código de verificación)' : 'Portal activado por el residente';
    case 'titular/restablecer_portal': return 'Portal restablecido en la caja: contraseña y sesiones borradas';
    // SCRUM-84: qué pasó con la cuenta del portal al cambiar el celular, dar de baja o convertir.
    case 'titular/cambiar_celular_portal': return CAMBIO_PORTAL[texto(despues.resultado)] ?? 'Portal: cambió el acceso';
    case 'titular/convertir': return `Cambio de tipo: ${tipo(antes.tipo)} → ${tipo(despues.tipo)}`;
    case 'vehiculo/crear': return `Vehículo agregado: ${[despues.marcaModelo, despues.placas].map(texto).filter(Boolean).join(' ') || 'sin datos'}`;
    case 'vehiculo/editar': return `Cambio de vehículo ${c.vehiculos.get(f.entidadId) ?? ''}`.trim();
    case 'vehiculo/completar': return `Dato del vehículo completado: ${campos(f.despues)}`;
    case 'ticket/crear': {
      const a = objeto(despues.sustituyeA); // spec 040
      const sustituido = texto(a.folio);
      const sobrante = objeto(a.sobrante);
      // Spec 043: lo que usó del anulado y lo que sobró.
      const uso = typeof a.saldoAplicadoCentavos === 'number' && a.saldoAplicadoCentavos > 0 ? ` y usa ${pesos(a.saldoAplicadoCentavos)} de él` : '';
      const devuelto = sobrante.metodo ? `; se devolvieron ${pesos(sobrante.montoCentavos)} ${FORMA_DEVOLUCION[texto(sobrante.metodo)] ?? ''}`.trimEnd() : '';
      const entrega = despues.entrega && despues.totalCentavos === 0 ? ' por entrega de TAG, sin cobro' : ''; // spec 042
      return `Ticket ${c.tickets.get(f.entidadId) ?? texto(despues.folio)} emitido${entrega}${despues.requiereFactura ? ' con factura' : ''}${sustituido ? `, sustituye al ticket ${sustituido}${uso}${devuelto}` : ''}`;
    }
    case 'ticket/anular': {
      const d = objeto(despues.devolucion); // spec 043; las de antes no la traen
      const devuelto = despues.devolucion === undefined ? '' : d.metodo ? `, se devolvieron ${pesos(d.montoCentavos)} ${FORMA_DEVOLUCION[texto(d.metodo)] ?? ''}`.trimEnd() : ', sin devolución';
      // Spec 052: «Anular y cobrar de nuevo» no tiene solicitud ni devolución al anular (lo que sobra sale al cobrar el nuevo).
      if (despues.sinAutorizacion) return `Ticket ${c.tickets.get(f.entidadId) ?? texto(despues.folio)} anulado sin autorización para cobrarlo de nuevo`;
      return `Ticket ${c.tickets.get(f.entidadId) ?? texto(despues.folio)} anulado${devuelto}`;
    }
    case 'ticket/anular_y_cobrar': { // spec 052
      const nuevo = objeto(despues.ticketNuevo);
      const dif = typeof despues.diferenciaCentavos === 'number' ? despues.diferenciaCentavos : 0;
      const forma = texto(despues.diferenciaMetodo);
      const cuanto = dif > 0 ? `; se cobraron ${pesos(dif)} más` : dif < 0 ? `; se devolvieron ${pesos(-dif)} ${FORMA_DEVOLUCION[forma] ?? ''}`.trimEnd() : '; sin diferencia';
      return `Ticket ${c.tickets.get(f.entidadId) ?? texto(despues.folio)} anulado y cobrado de nuevo en el ticket ${texto(nuevo.folio)}${cuanto}`;
    }
    // Spec 045: con la clase del documento.
    case 'documento/adjuntar': return `Documento adjuntado${despues.enSuCelular ? ' en su celular' : ''}${clase(despues)}`;
    case 'documento/reemplazar': return `Documento reemplazado${despues.enSuCelular ? ' en su celular' : ''}${clase(despues)}`;
    case 'documento/abrir': return `Documento abierto${clase(despues)}`;
    case 'documento/firmar': return `Documento firmado${despues.medio === 'papel' ? ' en papel' : despues.medio === 'celular' ? ' en su celular' : ''}: ${POR_FIRMAR[texto(despues.clase)] ?? ''}`;
    case 'documento/imprimir_para_firmar': return `Documento impreso para firmar: ${POR_FIRMAR[texto(despues.clase)] ?? ''}`;
    case 'documento/crear_codigo_firma': return 'Código para firmar en su celular';
    case 'documento/cancelar_codigo_firma': return 'Código para firmar en su celular: cancelado';
    // Spec 051: a nombre de la ancla del pre-registro.
    case 'documento/crear_pre_registro': return 'Pre-registro creado para llenarlo en su celular';
    case 'documento/renovar_pre_registro': return 'Pre-registro: QR nuevo';
    case 'documento/terminar_pre_registro': return 'Pre-registro terminado en su celular';
    case 'documento/retomar_pre_registro': return 'Pre-registro retomado en la caja';
    case 'documento/soltar_pre_registro': return 'Pre-registro: la caja lo soltó';
    case 'documento/enviar_correo_pre_registro': return 'Pre-registro: enlace enviado por correo';
    case 'documento/cancelar_pre_registro': return 'Pre-registro cancelado';
    case 'documento/eliminar': return `Documento eliminado${clase(despues)}`;
    case 'documento/descargar': return 'Documento descargado';
  }
  if (f.entidad === 'tag') {
    const numero = texto(despues.numero) || (c.tags.get(f.entidadId) ?? '');
    switch (f.accion) {
      case 'crear': return despues.reponeA ? `Reposición: ${texto(despues.reponeA)} por ${numero}` : `Alta del TAG ${numero}`;
      case 'activar': return `TAG ${numero}: activado`;
      case 'revertir_reposicion': return `TAG ${numero}: vuelve a ${texto(despues.estadoAdmin)} (se anuló la reposición)`; // T-21: la anulación deshace la reposición
      case 'sacar': return `TAG ${numero}: SACADO`; // historia: SACAR ya no existe (spec 017)
      case 'reintegrar': return `TAG ${numero}: reintegrado`; // historia: SACAR ya no existe (spec 017)
      case 'cancelar':
        if (f.motivo === 'reposición') return `TAG ${numero}: cancelado por reposición`;
        return antes.estadoAdmin === 'sacado' ? `TAG ${numero}: cancelado (era SACADO)` : `TAG ${numero}: cancelado`; // spec 017: la migración fin-sacado
      case 'reactivar': return `TAG ${numero}: reactivado`; // spec 017, S-4
      // Spec 041: el número deja de ser de esta persona (o vuelve a ella, si se marcó por error).
      case 'soltar_numero': return `TAG ${numero}: ${despues.causa === 'cobro' ? 'se usó otra vez al cobrar de nuevo' : despues.causa === 'bloqueado' ? `bloqueado (${despues.motivoBloqueo === 'danado' ? 'dañado' : texto(despues.motivoBloqueo)})` : 'devuelto'}`;
      case 'recuperar_numero': return `TAG ${numero}: no estaba devuelto, se corrigió`;
      // Spec 019: por TAG o por su casa (`despues.clave`, o `despues.unidadId` cuando lo espeja un cambio de casa).
      case 'suspender': return `TAG ${numero}: suspendido${porCasa(despues)}`;
      // Spec 019 (T-0 complementario): la solicitud y, al aprobarla, el reembolso (en la casa, una entrada por TAG cubierto).
      case 'solicitar_suspension': return `TAG ${numero}: suspensión solicitada${porCasa(despues)}`;
      case 'rechazar_suspension': return `TAG ${numero}: solicitud de suspensión rechazada${porCasa(despues)}`;
      case 'reembolsar': return `TAG ${numero}: reembolso de ${pesos(despues.montoCentavos)} en ${texto(despues.metodo)}${texto(despues.clave) ? ` (casa ${texto(despues.clave)})` : ''}`;
      // Spec 036 (M1): `causa: 'mes_pagado'` = reanudado sin ticket porque el mes en curso ya estaba pagado.
      case 'reanudar':
        if (despues.causa === 'mes_pagado') return `TAG ${numero}: reanudado sin cobro${porCasa(despues)}, pagado hasta ${mesCorto(texto(despues.pagadoHasta))}`;
        return `TAG ${numero}: reanudado${porCasa(despues)}${texto(despues.pagadoHasta) ? `, pagado hasta ${texto(despues.pagadoHasta)}` : ''}`;
      case 'reponer': return `TAG ${numero}: cancelado por reposición`; // T-20: la reposición activa deja la baja del anterior con esta acción
      case 'editar': return `TAG ${numero}: cambio de unidad o vehículo`;
      case 'convertir': return `TAG ${numero}: ${despues.sinCobro ? 'deja de cobrarse' : 'vuelve a cobrarse'} por cambio de tipo`;
      case 'importar_sin_cobro': return `TAG ${numero}: deja de cobrarse por la importación`;
      case 'regresar_pagado_hasta': return `TAG ${numero}: pagado hasta regresado a ${texto(despues.pagadoHasta) || texto(antes.pagadoHasta)}`;
      case 'espejar_casa': return `TAG ${numero}: toma el pagado hasta de su casa (${texto(despues.pagadoHasta) || 'sin pago'})`; // spec 008, P-15/P-16
    }
    return `TAG ${numero}: ${f.accion}`;
  }
  return `${f.entidad}: ${f.accion}`;
}
