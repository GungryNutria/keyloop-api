export type TipoTitular = 'residente' | 'proveedor' | 'escolar' | 'visita_programada' | 'personal_especial';

export type EstadoAdmin = 'activo' | 'sacado' | 'cancelado' | 'pendiente_activar';

export type EstadoCobranza = 'OK' | 'AVISAR' | 'MOROSO' | 'SUSPENDER' | 'SIN_PAGO';

/** Etiqueta derivada de SUSPENDER (spec 017, D-3): nulo en cualquier otro estado. El enum de cobranza no cambia. */
export type Suspension = 'SUSPENDIDO' | 'MOROSO';

export type Metodo = 'efectivo' | 'tarjeta' | 'transferencia';
