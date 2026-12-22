export class CambioCargaDto {
  tagId!: string;
  numero!: string;
  titular!: string | null;
  /** Entran: `nuevo` (el TAG es posterior a la carga anterior), `pagó` (volvió a entrar), `acceso de padres reabierto` (spec 028: en la carga anterior estaba fuera por el switch de padres) o `marcado como personal escolar` (spec 028: igual, y después le pusieron el puesto `docente`). Salen: `SUSPENDER`, `CANCELADO` (también los sacados, spec 017), `REPOSICION`, `PENDIENTE_ACTIVAR`, `SUSPENDIDO` (spec 019: lo suspendió un supervisor o administrador; no es la etiqueta `suspension`), `ACCESO_PADRES` (spec 028: solo por el switch de padres; cualquier otro motivo gana) u `otro`. */
  motivo!: string;
  /**
   * Spec 017 (D-3): en las salidas por SUSPENDER, `SUSPENDIDO` (1 corte sin pagar) o `MOROSO` (2 o más); nulo en cualquier
   * otro caso. Una salida con motivo `SUSPENDER` y `suspension` nula es un TAG SIN_PAGO (nunca pagó): se muestra "Sin pagos".
   * La etiqueta "Moroso" de la web es cualquier SUSPENDER (desde el primer corte); este `MOROSO` es solo 2 cortes o más.
   */
  suspension!: 'SUSPENDIDO' | 'MOROSO' | null;
  /** Solo en las salidas con motivo `REPOSICION`: el TAG que lo reemplazó, que entra en esta misma carga; si no, `null`. */
  reemplazadoPor!: { tagId: string; numero: string } | null;
}

export class TotalOrganizacionDto {
  tipo!: 'residente' | 'proveedor' | 'escolar' | 'visita_programada' | 'personal_especial';
  /** Categoría de `*Organization` de ese tipo (segunda parte, p. ej. `Residente`). */
  organizacion!: string;
  filas!: number;
  tags!: number;
}

export class ResumenCargaDto {
  /** Carga contra la que se compara; nulo en la primera. */
  cargaAnteriorId!: string | null;
  filas!: number;
  tags!: number;
  /** Filas y TAGs por tipo de titular, los cinco tipos siempre (en cero si no hay); su suma es `filas` y `tags`. */
  porOrganizacion!: TotalOrganizacionDto[];
  entran!: CambioCargaDto[];
  salen!: CambioCargaDto[];
}

export class CargaDto {
  id!: string;
  generadaEn!: string;
  generadaPor!: { id: string; nombre: string };
  filas!: number;
  tags!: number;
}

export class CargaGeneradaDto extends CargaDto {
  entran!: CambioCargaDto[];
  salen!: CambioCargaDto[];
}
