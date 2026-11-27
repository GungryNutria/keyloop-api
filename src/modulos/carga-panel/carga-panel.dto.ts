export class CambioCargaDto {
  tagId!: string;
  numero!: string;
  titular!: string | null;
  /** Entran: `nuevo` (el TAG es posterior a la carga anterior) o `pagó` (volvió a entrar). Salen: `SUSPENDER`, `SACADO`, `CANCELADO` o `otro`. */
  motivo!: string;
}

export class ResumenCargaDto {
  /** Carga contra la que se compara; nulo en la primera. */
  cargaAnteriorId!: string | null;
  filas!: number;
  tags!: number;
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
