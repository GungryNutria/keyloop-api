/** Lo que la caja debe capturar al dar de alta (spec 040, parte A). La importación tiene sus propias reglas y no pasa por aquí. */

export type DatoObligatorio = 'celular' | 'puesto' | 'alumno' | 'nivel' | 'escuela' | 'dependenciaMotivo';

/**
 * Los datos obligatorios de un alta, además del nombre y la unidad del residente. No es `exigeTelefono` (`contacto.ts`): aquella también
 * decide la importación, la edición y el cambio de tipo, donde visita programada y personal especial siguen sin exigir teléfono.
 */
export function obligatoriosDeAlta(tipo: string, puesto: string | null | undefined): DatoObligatorio[] {
  if (tipo === 'personal_especial') return ['celular', 'dependenciaMotivo'];
  if (tipo !== 'escolar') return ['celular'];
  if (puesto === 'padre de familia') return ['celular', 'puesto', 'alumno', 'nivel'];
  if (puesto === 'docente') return ['celular', 'puesto', 'escuela'];
  return ['celular', 'puesto'];
}

/** Máximo de letras o números en unas placas; guiones y espacios no cuentan. */
export const PLACAS_MAX = 8;

export function placasDentroDelTope(placas: string): boolean {
  return (placas.match(/[\p{L}\p{N}]/gu) ?? []).length <= PLACAS_MAX;
}
