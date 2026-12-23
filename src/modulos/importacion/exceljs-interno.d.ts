/** Lo que `lector-xlsx.ts` usa por dentro de ExcelJS 4.4.0 (sin tipos publicados). */
declare module 'exceljs/lib/xlsx/xform/sheet/worksheet-xform' {
  interface CeldaCruda {
    address?: string;
    type?: number;
    value?: unknown;
  }
  export interface FilaCruda {
    number: number;
    cells: CeldaCruda[];
    style?: unknown;
  }
  interface ListaDeFilas {
    model: FilaCruda[] | null;
    childXform: { reconcile(fila: FilaCruda, opciones: object): void };
    parseOpen(nodo: unknown): boolean;
    parseText(texto: string): void;
    parseClose(nombre: string): boolean;
  }
  export default class WorksheetXform {
    constructor(opciones?: { maxCols?: number; ignoreNodes?: string[] });
    map: { sheetData: ListaDeFilas };
    parseStream(flujo: AsyncIterable<string | Buffer> | NodeJS.ReadableStream): Promise<unknown>;
  }
}
