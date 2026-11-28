export class CambioCargaDto {
  tagId!: string;
  numero!: string;
  titular!: string | null;
  /** Entran: `nuevo` (el TAG es posterior a la carga anterior) o `pagó` (volvió a entrar). Salen: `SUSPENDER`, `SACADO`, `CANCELADO` o `otro`. */
  motivo!: string;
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
