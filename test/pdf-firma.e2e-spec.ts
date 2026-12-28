import { generarDocumento, type DocumentoPorFirmar } from '../src/comun/pdf-firma';
import type { Trazo } from '../src/core/firmas';
import { paginasPdf } from './pdf-paginas';

/** Spec 045 (G3b): el PDF que genera keyloop. No usa la base; va con las de integración porque pdfkit pide `--experimental-vm-modules`. */
const TRAZO: Trazo = { ancho: 400, alto: 200, lineas: [[[20, 180], [20, 20]], [[20, 180], [380, 180]], [[60, 40], [120, 90], [200, 60]]] };
const base: DocumentoPorFirmar = {
  titulo: 'Reglamento de residentes', version: '2027-01-01', borrador: false, texto: '# Reglamento\n\nUn párrafo con **negritas** adentro.\n\n1. Uno\n2. Dos\n\n- Punto', huella: 'a1b2c3d4e5f60718'.repeat(4), logo: null,
  textos: { nombre: 'Ana Prueba', fecha: '27 dic 2026 11:05', domicilio: 'Calle Ejemplo, int. 101', atendio: 'Caja Demo' }, trazo: TRAZO, declaracion: 'Leí el reglamento y lo acepto.',
};
const paginas = async (d: DocumentoPorFirmar) => paginasPdf((await generarDocumento(d)).pdf);
const plano = (t: string) => t.replace(/\s+/g, ' ');

describe('PDF del documento firmado (spec 045)', () => {
  it('lleva el texto, las listas, los datos y el pie en cada hoja', async () => {
    const [p, ...mas] = await paginas(base);
    expect(mas).toEqual([]);
    const t = plano(p.texto);
    for (const x of ['Reglamento', 'Un párrafo con', 'negritas', 'adentro.', '1.', 'Dos', '•', 'Leí el reglamento y lo acepto.', 'Firma', 'Nombre completo', 'Ana Prueba', '27 dic 2026 11:05', 'Calle Ejemplo, int. 101', 'Atendió', 'Caja Demo', 'Reglamento de residentes · Versión 2027-01-01 · Huella a1b2c3d4e5f60718', 'Página 1 de 1']) expect([x, t.includes(x)]).toEqual([x, true]);
    expect(t).not.toContain('BORRADOR');
    expect(plano((await paginas({ ...base, borrador: true }))[0].texto)).toContain('BORRADOR · Reglamento');
  });

  it('imprime los números escritos, con saltos y de varias cifras, sin encimarlos con el texto', async () => {
    const [p] = await paginas({ ...base, texto: '3. Tres\n5. Cinco\n\nTexto.\n\n118. Largo' });
    const lineas = p.lineas.map((l) => l.texto.trim());
    expect(lineas.filter((l) => /^\d+\.$/.test(l))).toEqual(['3.', '5.', '118.']);
    const [numero, texto] = ['118.', 'Largo'].map((t) => p.lineas.find((l) => l.texto.trim() === t)?.x as number);
    expect(texto - numero).toBeGreaterThan(24); // «118.» mide 20.4 puntos
  });

  it('el bloque de firma queda completo en una sola hoja, sea cual sea el largo del texto y de los datos', async () => {
    const largos = { nombre: 'Nombre Larguísimo De Persona Ficticia '.repeat(3).trim(), fecha: '27 dic 2026 11:05', domicilio: 'Calle Con Un Nombre Muy Largo De Ejemplo Número Mil Doscientos, edificio B, int. 402, Privada De Nombre También Largo', atendio: 'Persona Que Atiende Con Nombre Largo' };
    const total = new Set<number>();
    for (let parrafos = 0; parrafos <= 36; parrafos++) {
      const texto = `# Reglamento\n\n${Array.from({ length: parrafos }, (_, i) => `Párrafo ${i + 1} de ejemplo, con suficiente texto para ocupar un par de renglones en la hoja y empujar la firma hacia abajo poco a poco.`).join('\n\n')}`;
      const hojas = await paginas({ ...base, texto, textos: largos });
      total.add(hojas.length);
      const conFirma = hojas.filter((h) => ['Firma', 'Nombre completo', 'Fecha y hora', 'Domicilio', 'Atendió'].some((x) => h.lineas.some((l) => l.texto.trim() === x)));
      expect([parrafos, conFirma.length]).toEqual([parrafos, 1]);
      const t = plano(conFirma[0].texto);
      for (const v of Object.values(largos)) expect([parrafos, v, t.includes(v)]).toEqual([parrafos, v, true]);
      // Nada del bloque pisa el pie.
      const pie = conFirma[0].lineas.find((l) => l.texto.startsWith('Página'))?.y as number;
      for (const l of conFirma[0].lineas.filter((x) => !/Página|Huella/.test(x.texto))) expect(l.y).toBeLessThan(pie - 8);
      hojas.forEach((h, i) => expect(plano(h.texto)).toContain(`Página ${i + 1} de ${hojas.length}`));
    }
    expect(total.size).toBeGreaterThan(1); // de verdad pasó por varias hojas
  });

  it('«Ł», la tilde suelta y otros alfabetos no salen como otra letra', async () => {
    const t = plano((await paginas({ ...base, texto: 'Atención: ¿señas “así” – sí…', textos: { ...base.textos, nombre: 'Łucja Zoé Ñandú 李' } }))[0].texto);
    expect([t.includes('Lucja Zoé Ñandú ?'), t.includes('Atención: ¿señas “así” – sí…')]).toEqual([true, true]);
  });

  it('en papel es la misma hoja, sin trazo y con la fecha para llenar; sin casa, el domicilio va vacío', async () => {
    const { pdf } = await generarDocumento({ ...base, trazo: null, textos: { ...base.textos, fecha: '', domicilio: '' } });
    const t = plano(paginasPdf(pdf)[0].texto);
    expect([t.includes('Ana Prueba'), t.includes('Fecha y hora Domicilio Atendió'), t.includes('Un párrafo con')]).toEqual([true, true, true]);
    // Las líneas del trazo son lo único que usa puntas redondas.
    expect([pdf.toString('latin1').includes('1 J'), (await generarDocumento(base)).pdf.toString('latin1').includes('1 J')]).toEqual([false, true]);
  });
});
