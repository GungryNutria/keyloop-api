import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { In } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import { estadoCobranza } from '../../core/estado-cobranza';
import { normalizarMes } from '../../core/meses';
import { estadoAdminDesdeEstatus } from '../../core/precalculo-inovaccess';
import { claveUnidad, normalizarEdificio, normalizarInterior, normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Calle, Importacion, Privada, Tag, Titular, Unidad, Vehiculo } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { FilaLeida, Hoja, leerArchivo } from './plantilla';

const LOTE = 1000;
const TIPOS = ['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial'];
const NIVELES = ['kinder', 'primaria', 'secundaria'];
const PUESTOS = ['padre de familia', 'docente'];
const ESTATUS_CONOCIDOS = ['OK', 'AVISAR', 'MOROSO', 'SUSPENDER', 'SACAR', 'CANCELAR'];
const CORREO = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const placasNorm = (p: string): string => p.toLowerCase().replace(/[^a-z0-9]/g, '');
const vacio = (x: string | null | undefined): string | null => (x === undefined || x === null || x.trim() === '' ? null : x.trim());
const SI = new Set(['si', 'sí', 'true', '1', 'con factura', 'con']);

type Accion = 'nueva' | 'actualizada' | 'sinCambios';

export interface ErrorFila {
  hoja: Hoja;
  fila: number;
  columna: string;
  motivo: string;
}

interface PlanCalle { nombre: string; nombreNorm: string; claveCorta: string; accion: Accion }
interface PlanUnidad { clave: string; calleNorm: string; edificio: string | null; interior: string; busqueda: string }
interface PlanTitular {
  claveExterna: string; tipo: string; nombre: string; celular: string | null; correo: string | null; unidadClave: string | null; tenencia: string | null;
  razonSocial: string | null; conFactura: boolean; escuela: string | null; puesto: string | null; alumno: string | null; nivel: string | null;
  dependenciaMotivo: string | null; comentarios: string | null; accion: Accion;
}
interface PlanVehiculo { titular: string; marcaModelo: string; placas: string; accion: Accion }
interface PlanTag { numero: string; titular: string; placas: string | null; pagadoHasta: string | null; estatus: string | null; estadoAdmin: 'activo' | 'sacado' | 'cancelado'; accion: Accion }
export interface Plan { calles: PlanCalle[]; unidades: PlanUnidad[]; titulares: PlanTitular[]; vehiculos: PlanVehiculo[]; tags: PlanTag[] }

export interface Conteos { nuevas: number; actualizadas: number; sinCambios: number; conError: number }
export interface Resumen {
  conteos: Conteos;
  porHoja: Record<string, Conteos>;
  errores: ErrorFila[];
  unidadesNuevas: string[];
  noNormalizadas: { fila: number; direccion: string; motivo: string }[];
  /** Una fila por TAG con lo que tendrá (REQ-101, AC-55). */
  tags: { numero: string; titular: string; pagadoHasta: string | null; estadoKeyloop: string; estatusExcel: string | null; diferencia: boolean; estadoAdmin: string; accion: Accion }[];
  diferenciasEstatus: { porTag: number; totales: { excel: Record<string, number>; keyloop: Record<string, number> } };
  /** Titulares agrupados por clave, para que se revise (plan.md §Importación). */
  titularesNuevos: number;
}

/** Importación de calles, titulares, vehículos y TAGs desde la plantilla (REQ-39 a REQ-43, REQ-45, REQ-101). */
@Injectable()
export class ImportacionService {
  /** Solo para pruebas: provoca una falla al guardar el lote indicado (1 = el primero). */
  fallaSimuladaEnLote: number | null = null;

  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  async vistaPrevia(datos: Buffer, nombre: string, hojaCsv?: string): Promise<{ id: string } & Resumen> {
    const s = this.contexto.sesion();
    const filas = await leerArchivo(datos, nombre, hojaCsv);
    const { resumen, plan } = await this.analizar(filas);
    const id = (await this.m.insert(Importacion, ({
      empresaId: s.empresaId as string, privadaId: this.privadaId, archivoNombre: nombre, archivoSha256: createHash('sha256').update(datos).digest('hex'),
      estado: 'vista_previa', conteos: resumen.conteos as unknown as Record<string, unknown>, resultado: { resumen, plan } as unknown as Record<string, unknown>,
      creadaPor: s.usuarioId, creadoPor: s.usuarioId,
    }) as object)).identifiers[0].id as string;
    await this.bitacora.registrar({ entidad: 'importacion', entidadId: id, privadaId: this.privadaId, accion: 'vista_previa', despues: { archivo: nombre, ...resumen.conteos } });
    return { id, ...resumen };
  }

  async ver(id: string): Promise<{ id: string; estado: string; archivoNombre: string; creadaEn: string; confirmadaEn: string | null; conteos: Conteos } & Partial<Resumen>> {
    const i = await this.m.findOneBy(Importacion, { id, privadaId: this.privadaId });
    if (!i) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const resumen = (i.resultado as { resumen?: Resumen } | null)?.resumen;
    return { id: i.id, estado: i.estado, archivoNombre: i.archivoNombre, creadaEn: i.creadoEn.toISOString(), confirmadaEn: i.confirmadaEn?.toISOString() ?? null, conteos: i.conteos as unknown as Conteos, ...resumen };
  }

  async listar(): Promise<{ id: string; estado: string; archivoNombre: string; creadaEn: string; creadaPor: string; conteos: Conteos }[]> {
    const filas = await this.m.find(Importacion, { where: { privadaId: this.privadaId }, order: { creadoEn: 'DESC' }, select: { id: true, estado: true, archivoNombre: true, creadoEn: true, creadaPor: true, conteos: true } });
    return filas.map((i) => ({ id: i.id, estado: i.estado, archivoNombre: i.archivoNombre, creadaEn: i.creadoEn.toISOString(), creadaPor: i.creadaPor, conteos: i.conteos as unknown as Conteos }));
  }

  // --- análisis (no escribe nada) ---

  private async analizar(filas: FilaLeida[]): Promise<{ resumen: Resumen; plan: Plan }> {
    const p = await this.m.findOneByOrFail(Privada, { id: this.privadaId });
    const hoy = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    const errores: ErrorFila[] = [];
    const porHoja: Record<string, Conteos> = {};
    const contar = (hoja: Hoja, c: keyof Conteos) => {
      porHoja[hoja] ??= { nuevas: 0, actualizadas: 0, sinCambios: 0, conError: 0 };
      porHoja[hoja][c]++;
    };
    const falla = (f: FilaLeida, columna: string, motivo: string) => {
      errores.push({ hoja: f.hoja, fila: f.fila, columna, motivo });
      return false;
    };
    const cuenta = (f: FilaLeida, a: Accion) => contar(f.hoja, a === 'nueva' ? 'nuevas' : a === 'actualizada' ? 'actualizadas' : 'sinCambios');

    const [calles, unidades, titulares, tags, vehiculos] = await Promise.all([
      this.m.find(Calle, { where: { privadaId: this.privadaId } }),
      this.m.find(Unidad, { where: { privadaId: this.privadaId } }),
      this.m.find(Titular, { where: { privadaId: this.privadaId } }),
      this.m.find(Tag, { where: { privadaId: this.privadaId } }),
      this.m.find(Vehiculo, { where: { privadaId: this.privadaId } }),
    ]);
    const callesDb = new Map(calles.map((c) => [c.nombreNorm, c]));
    const unidadesDb = new Map(unidades.map((u) => [u.clave, u]));
    const titularesDb = new Map(titulares.filter((t) => t.claveExterna).map((t) => [t.claveExterna as string, t]));
    const tagsDb = new Map(tags.map((t) => [t.numero, t]));
    const titularPorId = new Map(titulares.map((t) => [t.id, t]));
    const vehiculosDb = new Map(vehiculos.map((v) => [`${v.titularId}|${v.placasNorm}`, v]));
    const por = (hoja: Hoja) => filas.filter((f) => f.hoja === hoja);

    const plan: Plan = { calles: [], unidades: [], titulares: [], vehiculos: [], tags: [] };

    // Calles
    const callesArchivo = new Map<string, string>(); // nombreNorm -> claveCorta
    const vistasCalle = new Set<string>();
    for (const f of por('Calles')) {
      const nombre = vacio(f.v.nombre);
      const clave = vacio(f.v.clave_corta);
      if (!nombre) { contar(f.hoja, 'conError'); falla(f, 'nombre', 'El nombre es obligatorio.'); continue; }
      if (!clave || !/^[A-Za-z0-9]{1,10}$/.test(clave)) { contar(f.hoja, 'conError'); falla(f, 'clave_corta', 'La clave corta son de 1 a 10 letras o números.'); continue; }
      const norm = normalizarTexto(nombre);
      if (vistasCalle.has(norm)) { contar(f.hoja, 'conError'); falla(f, 'nombre', 'La calle está repetida en el archivo.'); continue; }
      vistasCalle.add(norm);
      const previa = callesDb.get(norm);
      const accion: Accion = !previa ? 'nueva' : previa.claveCorta === clave.toUpperCase() ? 'sinCambios' : 'actualizada';
      cuenta(f, accion);
      callesArchivo.set(norm, clave.toUpperCase());
      plan.calles.push({ nombre, nombreNorm: norm, claveCorta: clave.toUpperCase(), accion });
    }
    const claveDeCalle = (norm: string): string | undefined => callesArchivo.get(norm) ?? callesDb.get(norm)?.claveCorta;

    // Titulares
    const noNormalizadas: Resumen['noNormalizadas'] = [];
    const clavesVistas = new Set<string>();
    const unidadesNuevas = new Map<string, PlanUnidad>();
    const titularesValidos = new Map<string, string>(); // claveExterna -> tipo
    for (const f of por('Titulares')) {
      const v = f.v;
      const claveExterna = vacio(v.clave_externa) as string;
      const tipo = normalizarTexto(v.tipo);
      const antes = errores.length;
      if (clavesVistas.has(claveExterna)) falla(f, 'clave_externa', 'La clave está repetida en el archivo.');
      clavesVistas.add(claveExterna);
      if (!TIPOS.includes(tipo)) falla(f, 'tipo', `El tipo debe ser ${TIPOS.join(', ')}.`);
      if (!vacio(v.nombre)) falla(f, 'nombre', 'El nombre es obligatorio.');
      const celular = vacio(v.celular)?.replace(/\D/g, '') ?? null;
      if (celular !== null ? celular.length !== 10 : ['residente', 'proveedor', 'escolar'].includes(tipo)) falla(f, 'celular', 'El celular debe tener 10 dígitos.');
      if (vacio(v.correo) && !CORREO.test(v.correo)) falla(f, 'correo', 'El correo no tiene un formato válido.');
      if (tipo === 'residente') {
        const tenencia = normalizarTexto(v.tenencia);
        if (!['propietario', 'inquilino'].includes(tenencia)) falla(f, 'tenencia', 'La tenencia es propietario o inquilino.');
      }
      if (tipo === 'proveedor' && !vacio(v.razon_social)) falla(f, 'razon_social', 'La razón social es obligatoria.');
      if (tipo === 'escolar') {
        if (!vacio(v.alumno)) falla(f, 'alumno', 'El alumno es obligatorio.');
        if (!NIVELES.includes(normalizarTexto(v.nivel))) falla(f, 'nivel', 'El nivel es kinder, primaria o secundaria.');
        if (vacio(v.puesto) && !PUESTOS.includes(normalizarTexto(v.puesto))) falla(f, 'puesto', 'El puesto es padre de familia o docente.');
      }
      // Unidad: la dirección se normaliza y se relaciona con el catálogo de calles (REQ-111).
      let unidadClave: string | null = null;
      const direccion = [v.calle, v.edificio, v.interior].filter((x) => vacio(x)).join(' / ');
      if (vacio(v.calle) || vacio(v.interior) || tipo === 'residente') {
        const claveCalle = vacio(v.calle) ? claveDeCalle(normalizarTexto(v.calle)) : undefined;
        if (!vacio(v.calle)) {
          noNormalizadas.push({ fila: f.fila, direccion, motivo: 'Falta la calle.' });
          falla(f, 'calle', 'Un residente necesita su calle.');
        } else if (!claveCalle) {
          noNormalizadas.push({ fila: f.fila, direccion, motivo: 'La calle no está en el catálogo.' });
          falla(f, 'calle', 'La calle no está en el catálogo.');
        } else if (normalizarInterior(v.interior ?? '') === '') {
          noNormalizadas.push({ fila: f.fila, direccion, motivo: 'Falta el depto o casa.' });
          falla(f, 'interior', 'El depto o casa es obligatorio.');
        } else {
          const edificioNorm = normalizarEdificio(v.edificio ?? '');
          const interiorNorm = normalizarInterior(v.interior);
          unidadClave = claveUnidad(claveCalle, edificioNorm, interiorNorm);
          if (!unidadesDb.has(unidadClave) && !unidadesNuevas.has(unidadClave)) {
            unidadesNuevas.set(unidadClave, { clave: unidadClave, calleNorm: normalizarTexto(v.calle), edificio: vacio(v.edificio), interior: v.interior.trim(), busqueda: normalizarTexto(`${v.calle} ${edificioNorm} ${interiorNorm}`) });
          }
        }
      }
      if (errores.length > antes) { contar(f.hoja, 'conError'); continue; }

      const fila: PlanTitular = {
        claveExterna, tipo, nombre: v.nombre.trim(), celular, correo: vacio(v.correo), unidadClave, tenencia: tipo === 'residente' ? normalizarTexto(v.tenencia) : null,
        razonSocial: vacio(v.razon_social), conFactura: SI.has(normalizarTexto(v.con_factura)), escuela: vacio(v.escuela), puesto: vacio(v.puesto) ? normalizarTexto(v.puesto) : null,
        alumno: vacio(v.alumno), nivel: vacio(v.nivel) ? normalizarTexto(v.nivel) : null, dependenciaMotivo: vacio(v.dependencia_motivo), comentarios: vacio(v.comentarios), accion: 'nueva',
      };
      const previo = titularesDb.get(claveExterna);
      if (previo) {
        const unidadPrevia = previo.unidadId ? unidades.find((u) => u.id === previo.unidadId)?.clave ?? null : null;
        const igual = previo.nombre === fila.nombre && previo.celular === fila.celular && previo.correo === fila.correo && unidadPrevia === fila.unidadClave && previo.tenencia === fila.tenencia
          && previo.razonSocial === fila.razonSocial && previo.conFactura === fila.conFactura && previo.escuela === fila.escuela && previo.puesto === fila.puesto && previo.alumno === fila.alumno
          && previo.nivel === fila.nivel && previo.dependenciaMotivo === fila.dependenciaMotivo && previo.comentarios === fila.comentarios;
        fila.accion = igual ? 'sinCambios' : 'actualizada';
      }
      cuenta(f, fila.accion);
      titularesValidos.set(claveExterna, tipo);
      plan.titulares.push(fila);
    }
    plan.unidades = [...unidadesNuevas.values()];
    const existeTitular = (clave: string): boolean => titularesValidos.has(clave) || titularesDb.has(clave);
    const tipoTitular = (clave: string): string => titularesValidos.get(clave) ?? titularesDb.get(clave)?.tipo ?? 'residente';

    // Vehículos
    const vistos = new Set<string>();
    for (const f of por('Vehiculos')) {
      const titular = vacio(f.v.titular) as string;
      if (!existeTitular(titular)) { contar(f.hoja, 'conError'); falla(f, 'titular', 'El titular no está en el archivo ni en Keyloop.'); continue; }
      const marca = vacio(f.v.marca_modelo);
      const placas = vacio(f.v.placas);
      if (!marca || !placas) { contar(f.hoja, 'conError'); falla(f, marca ? 'placas' : 'marca_modelo', 'La marca o modelo y las placas son obligatorias.'); continue; }
      const k = `${titular}|${placasNorm(placas)}`;
      if (vistos.has(k)) { contar(f.hoja, 'conError'); falla(f, 'placas', 'El vehículo está repetido en el archivo.'); continue; }
      vistos.add(k);
      const dbT = titularesDb.get(titular);
      const previo = dbT ? vehiculosDb.get(`${dbT.id}|${placasNorm(placas)}`) : undefined;
      const accion: Accion = !previo ? 'nueva' : previo.marcaModelo === marca ? 'sinCambios' : 'actualizada';
      cuenta(f, accion);
      plan.vehiculos.push({ titular, marcaModelo: marca, placas, accion });
    }

    // TAGs
    const numerosVistos = new Set<string>();
    const resumenTags: Resumen['tags'] = [];
    const totalesExcel: Record<string, number> = {};
    const totalesKeyloop: Record<string, number> = {};
    for (const f of por('Tags')) {
      const numero = vacio(f.v.numero) as string;
      const titular = vacio(f.v.titular) as string;
      const antes = errores.length;
      if (!/^\d{8}$/.test(numero)) falla(f, 'numero', 'El TAG debe tener exactamente 8 dígitos.');
      else if (numerosVistos.has(numero)) falla(f, 'numero', 'El TAG está repetido en el archivo.');
      numerosVistos.add(numero);
      if (!existeTitular(titular)) falla(f, 'titular', 'El titular no está en el archivo ni en Keyloop.');
      let pagadoHasta: string | null = null;
      if (vacio(f.v.pagado_hasta)) {
        const crudo = f.v.pagado_hasta.trim();
        if (/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(crudo)) pagadoHasta = normalizarMes(crudo);
        else falla(f, 'pagado_hasta', 'El pagado hasta debe ser AAAA-MM.');
      }
      const estatus = vacio(f.v.estatus)?.toUpperCase() ?? null;
      if (estatus && !ESTATUS_CONOCIDOS.includes(estatus)) falla(f, 'estatus', `El estatus debe ser ${ESTATUS_CONOCIDOS.join(', ')}.`);
      const previo = tagsDb.get(numero);
      if (previo && existeTitular(titular) && titularesDb.get(titular)?.id !== previo.titularId && errores.length === antes) {
        falla(f, 'numero', `El TAG ya pertenece a ${titularPorId.get(previo.titularId)?.nombre ?? 'otro titular'}.`);
      }
      const placas = vacio(f.v.placas);
      if (placas && errores.length === antes && ![...plan.vehiculos].some((x) => x.titular === titular && placasNorm(x.placas) === placasNorm(placas)) && !(titularesDb.get(titular) && vehiculosDb.has(`${titularesDb.get(titular)?.id}|${placasNorm(placas)}`))) {
        falla(f, 'placas', 'Las placas no corresponden a un vehículo del titular.');
      }
      if (errores.length > antes) { contar(f.hoja, 'conError'); continue; }

      const estadoAdmin = estatus ? estadoAdminDesdeEstatus(estatus) : (previo?.estadoAdmin as 'activo' | 'sacado' | 'cancelado' | undefined) ?? 'activo';
      const estadoKeyloop = estadoCobranza({ pagadoHasta, sinCobro: ['visita_programada', 'personal_especial'].includes(tipoTitular(titular)), hoy, mesesGracia: p.mesesGracia, diasAviso: p.diasAviso });
      const clasifica = !previo ? 'nueva' : previo.pagadoHasta?.slice(0, 7) === pagadoHasta && previo.estadoAdmin === estadoAdmin && (previo.estatusExcel ?? null) === estatus ? 'sinCambios' : 'actualizada';
      cuenta(f, clasifica);
      plan.tags.push({ numero, titular, placas, pagadoHasta, estatus, estadoAdmin, accion: clasifica });
      // REQ-101: el estado que calcula Keyloop junto al capturado; SACAR y CANCELAR son estados administrativos, no de cobranza.
      const comparable = estatus !== null && ['OK', 'AVISAR', 'MOROSO', 'SUSPENDER'].includes(estatus);
      if (estatus) totalesExcel[estatus] = (totalesExcel[estatus] ?? 0) + 1;
      totalesKeyloop[estadoKeyloop] = (totalesKeyloop[estadoKeyloop] ?? 0) + 1;
      resumenTags.push({ numero, titular, pagadoHasta, estadoKeyloop, estatusExcel: estatus, diferencia: comparable && estatus !== estadoKeyloop, estadoAdmin, accion: clasifica });
    }

    const conteos: Conteos = { nuevas: 0, actualizadas: 0, sinCambios: 0, conError: 0 };
    for (const c of Object.values(porHoja)) (Object.keys(conteos) as (keyof Conteos)[]).forEach((k) => (conteos[k] += c[k]));
    const resumen: Resumen = {
      conteos, porHoja, errores, unidadesNuevas: plan.unidades.map((u) => u.clave), noNormalizadas, tags: resumenTags,
      diferenciasEstatus: { porTag: resumenTags.filter((t) => t.diferencia).length, totales: { excel: totalesExcel, keyloop: totalesKeyloop } },
      titularesNuevos: plan.titulares.filter((t) => t.accion === 'nueva').length,
    };
    return { resumen, plan };
  }

  // --- confirmar: una sola transacción (la de la petición), por lotes ---

  async confirmar(id: string): Promise<{ id: string; estado: string; conteos: Conteos }> {
    const s = this.contexto.sesion();
    const imp = await this.m.createQueryBuilder(Importacion, 'i').setLock('pessimistic_write').where('i.id = :id AND i.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (!imp) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    if (imp.estado !== 'vista_previa') throw new ErrorApi(409, 'IMPORTACION_RESUELTA', 'Esta importación ya se confirmó.', { detalles: { estado: imp.estado } });
    const { plan } = imp.resultado as unknown as { plan: Plan };
    const base = { empresaId: s.empresaId as string, privadaId: this.privadaId };
    let lote = 0;
    const lotes = async <T>(items: T[], escribir: (parte: T[]) => Promise<void>) => {
      for (let i = 0; i < items.length; i += LOTE) {
        if (this.fallaSimuladaEnLote !== null && ++lote === this.fallaSimuladaEnLote) throw new Error('Falla simulada al guardar un lote de la importación');
        await escribir(items.slice(i, i + LOTE));
      }
    };
    const crear = <T extends object>(clase: new () => T, valores: object[], actualizar: string[], conflicto: string[]) =>
      this.m.createQueryBuilder().insert().into(clase).values(valores as never[]).orUpdate(actualizar, conflicto).execute();

    // 1. Calles
    await lotes(plan.calles.filter((c) => c.accion !== 'sinCambios'), (parte) =>
      crear(Calle, parte.map((c) => ({ ...base, nombre: c.nombre, nombreNorm: c.nombreNorm, claveCorta: c.claveCorta, creadoPor: s.usuarioId })), ['clave_corta', 'nombre'], ['privada_id', 'nombre_norm']).then(() => undefined),
    );
    const idsCalle = new Map((await this.m.find(Calle, { where: { privadaId: this.privadaId } })).map((c) => [c.nombreNorm, c.id]));
    // 2. Unidades
    await lotes(plan.unidades, (parte) =>
      this.m.createQueryBuilder().insert().into(Unidad).values(parte.map((u) => ({ ...base, calleId: idsCalle.get(u.calleNorm) as string, edificio: u.edificio, interior: u.interior, clave: u.clave, busqueda: u.busqueda, creadoPor: s.usuarioId }))).orIgnore().execute().then(() => undefined),
    );
    const idsUnidad = new Map((await this.m.find(Unidad, { where: { privadaId: this.privadaId } })).map((u) => [u.clave, u.id]));
    // 3. Titulares
    await lotes(plan.titulares.filter((t) => t.accion !== 'sinCambios'), (parte) =>
      crear(
        Titular,
        parte.map((t) => ({
          ...base, claveExterna: t.claveExterna, tipo: t.tipo, nombre: t.nombre, busqueda: normalizarTexto(`${t.nombre} ${t.razonSocial ?? ''} ${t.alumno ?? ''} ${t.celular ?? ''}`), celular: t.celular, correo: t.correo,
          unidadId: t.unidadClave ? idsUnidad.get(t.unidadClave) ?? null : null, tenencia: t.tenencia, razonSocial: t.razonSocial, conFactura: t.conFactura, escuela: t.escuela, puesto: t.puesto,
          alumno: t.alumno, nivel: t.nivel, dependenciaMotivo: t.dependenciaMotivo, comentarios: t.comentarios, creadoPor: s.usuarioId,
        })),
        ['nombre', 'busqueda', 'celular', 'correo', 'unidad_id', 'tenencia', 'razon_social', 'con_factura', 'escuela', 'puesto', 'alumno', 'nivel', 'dependencia_motivo', 'comentarios'],
        ['privada_id', 'clave_externa'],
      ).then(() => undefined),
    );
    const idsTitular = new Map((await this.m.find(Titular, { where: { privadaId: this.privadaId } })).filter((t) => t.claveExterna).map((t) => [t.claveExterna as string, t.id]));
    // 4. Vehículos (llave natural: titular y placas normalizadas)
    const existentes = new Map((await this.m.find(Vehiculo, { where: { privadaId: this.privadaId, titularId: In([...idsTitular.values()]) } })).map((v) => [`${v.titularId}|${v.placasNorm}`, v]));
    const nuevos = plan.vehiculos.filter((v) => !existentes.has(`${idsTitular.get(v.titular)}|${placasNorm(v.placas)}`));
    await lotes(nuevos, (parte) =>
      this.m.insert(Vehiculo, parte.map((v) => ({ ...base, titularId: idsTitular.get(v.titular) as string, marcaModelo: v.marcaModelo, placas: v.placas, placasNorm: placasNorm(v.placas), creadoPor: s.usuarioId }))).then(() => undefined),
    );
    for (const v of plan.vehiculos.filter((x) => x.accion === 'actualizada')) {
      const previo = existentes.get(`${idsTitular.get(v.titular)}|${placasNorm(v.placas)}`);
      if (previo) await this.m.update(Vehiculo, { id: previo.id }, { marcaModelo: v.marcaModelo, placas: v.placas, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    }
    const idsVehiculo = new Map((await this.m.find(Vehiculo, { where: { privadaId: this.privadaId, titularId: In([...idsTitular.values()]) } })).map((v) => [`${v.titularId}|${v.placasNorm}`, v.id]));
    // 5. TAGs (llave natural: el número); un ESTATUS de SACAR o CANCELAR fija el estado administrativo
    await lotes(plan.tags.filter((t) => t.accion !== 'sinCambios'), (parte) =>
      crear(
        Tag,
        parte.map((t) => {
          const titularId = idsTitular.get(t.titular) as string;
          return {
            ...base, numero: t.numero, titularId, vehiculoId: t.placas ? idsVehiculo.get(`${titularId}|${placasNorm(t.placas)}`) ?? null : null,
            pagadoHasta: t.pagadoHasta ? `${t.pagadoHasta}-01` : null, pagadoHastaImportado: t.pagadoHasta ? `${t.pagadoHasta}-01` : null, estadoAdmin: t.estadoAdmin, estatusExcel: t.estatus, creadoPor: s.usuarioId,
          };
        }),
        ['pagado_hasta', 'pagado_hasta_importado', 'estado_admin', 'estatus_excel'],
        ['privada_id', 'numero'],
      ).then(() => undefined),
    );

    const conteos = (imp.resultado as unknown as { resumen: Resumen }).resumen.conteos;
    await this.m.update(Importacion, { id }, { estado: 'confirmada', confirmadaEn: new Date(), actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'importacion', entidadId: id, privadaId: this.privadaId, accion: 'confirmar', despues: { archivo: imp.archivoNombre, ...conteos } });
    return { id, estado: 'confirmada', conteos };
  }
}
