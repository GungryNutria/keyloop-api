import { Inject, Injectable } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { hoyEnZona } from '../../comun/hoy';
import { normalizarMes, sumarDias, ultimoDiaDelMes } from '../../core/meses';
import { METODOS } from '../../core/metodos-pago';
import type { Metodo } from '../../core/tipos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Privada } from '../../db/entidades';
import { CUENTA, ENTRO } from '../cierres/dinero-ticket';
import type { MiResumenDto, MisTicketsDto } from './mi-resumen.dto';

const DIAS_DEL_RITMO = 30;
const DIAS_PARA_PROMEDIO = 5;

interface Grupo {
  fecha: string;
  metodo: Metodo;
  cuenta: boolean;
  tickets: number;
  entro: string;
  atenciones: number;
}

const suma = <T>(xs: readonly T[], f: (x: T) => number): number => xs.reduce((a, x) => a + f(x), 0);

function misTickets(grupos: readonly Grupo[]): MisTicketsDto {
  const conDinero = grupos.filter((g) => g.cuenta);
  return {
    tickets: suma(grupos, (g) => g.tickets),
    entroCentavos: suma(conDinero, (g) => Number(g.entro)),
    metodos: METODOS.flatMap((metodo) => {
      const suyos = conDinero.filter((g) => g.metodo === metodo);
      return suyos.length ? [{ metodo, tickets: suma(suyos, (g) => g.tickets), entroCentavos: suma(suyos, (g) => Number(g.entro)) }] : [];
    }),
    sinCobro: suma(grupos.filter((g) => !g.cuenta), (g) => g.tickets),
  };
}

/** «Mis tickets» y «Mi ritmo» del Inicio (spec 056, E3): siempre de quien consulta y de la privada activa. */
@Injectable()
export class MiResumenService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async leer(): Promise<MiResumenDto> {
    const m = this.contexto.manager();
    const { usuarioId } = this.contexto.sesion();
    const privadaId = this.contexto.privadaActiva();
    const { zonaHoraria } = await m.findOneByOrFail(Privada, { id: privadaId });
    const hoy = hoyEnZona(zonaHoraria, this.config.keyloopHoy);
    const inicioMes = normalizarMes(hoy);
    const finMes = ultimoDiaDelMes(inicioMes);
    // Nunca es después del día 1 del mes (31 − 30 = 1): leer desde aquí cubre también el mes.
    const inicioRitmo = sumarDias(hoy, -DIAS_DEL_RITMO);

    // Una sola lectura para las tres partes: así cuadran entre sí aunque se cobre a la vez. La zona va en los límites para usar `tickets_creado`.
    // Es una atención el ticket que no sustituye a otro, si sigue vigente o si se cobró de nuevo; un anulado a secas no lo es.
    const grupos: Grupo[] = await m.query(
      `SELECT ((t.creado_en AT TIME ZONE $5)::date)::text AS fecha, t.metodo, ${CUENTA('t.')} AS cuenta, count(*)::int AS tickets, sum(${ENTRO('t.')})::text AS entro,
              (count(*) FILTER (WHERE t.sustituye_ticket_id IS NULL AND (t.estado = 'vigente'
                OR EXISTS (SELECT 1 FROM tickets n WHERE n.privada_id = $1 AND n.sustituye_ticket_id = t.id))))::int AS atenciones
       FROM tickets t
       WHERE t.privada_id = $1 AND t.cajero_id = $2
         AND t.creado_en >= (CAST($3 AS date)::timestamp AT TIME ZONE $5) AND t.creado_en < ((CAST($4 AS date) + 1)::timestamp AT TIME ZONE $5)
       GROUP BY 1, 2, 3 ORDER BY 1`,
      [privadaId, usuarioId, inicioRitmo, finMes, zonaHoraria],
    );

    const atencionesDe = (gs: readonly Grupo[]) => suma(gs, (g) => g.atenciones);
    const anteriores = grupos.filter((g) => g.fecha >= inicioRitmo && g.fecha < hoy);
    const dias = [...new Set(anteriores.map((g) => g.fecha))]
      .map((fecha) => ({ fecha, atenciones: atencionesDe(anteriores.filter((g) => g.fecha === fecha)) }))
      .filter((d) => d.atenciones > 0);
    return {
      hoy: misTickets(grupos.filter((g) => g.fecha === hoy)),
      mes: misTickets(grupos.filter((g) => g.fecha >= inicioMes)),
      ritmo: {
        hoy: atencionesDe(grupos.filter((g) => g.fecha === hoy)),
        dias,
        promedio: dias.length < DIAS_PARA_PROMEDIO ? null : Math.round(suma(dias, (d) => d.atenciones) / dias.length),
        diasDelPromedio: dias.length,
      },
    };
  }
}
