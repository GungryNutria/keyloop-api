import { correoDePreRegistro, type DatosCorreoPreRegistro } from './correo-registro';

const TOKEN = 'A'.repeat(43);
const datos: DatosCorreoPreRegistro = { para: 'vecina@example.com', privada: 'Privada de Ejemplo', zona: 'America/Monterrey', origen: 'https://keyloop.example', token: TOKEN, venceEn: new Date('2026-12-06T17:05:00Z') };

describe('correoDePreRegistro', () => {
  it('en texto y en HTML lleva InnovAccess, la privada, el enlace, cuándo vence y qué hacer si no se pidió', () => {
    const c = correoDePreRegistro(datos);
    expect(c.para).toBe('vecina@example.com');
    expect(c.asunto).toBe('InnovAccess: completa tu registro en Privada de Ejemplo');
    for (const cuerpo of [c.texto, c.html]) {
      expect(cuerpo).toContain('InnovAccess');
      expect(cuerpo).toContain('Privada de Ejemplo');
      expect(cuerpo).toContain(`https://keyloop.example/registro#${TOKEN}`);
      expect(cuerpo).toContain('El enlace vence el 6 dic 2026 11:05.');
      expect(cuerpo).toContain('Si no lo pediste, ignora este mensaje');
    }
    expect(c.html).toContain(`<a href="https://keyloop.example/registro#${TOKEN}"`);
    expect(c.html).toContain('>Continuar registro</a>');
    expect(c.asunto).not.toContain(TOKEN);
  });

  it('un nombre de privada con HTML o saltos de línea no entra al HTML ni parte el asunto', () => {
    const c = correoDePreRegistro({ ...datos, privada: 'Los <img src=x> "Pinos" & más\r\nBcc: otra@example.com' });
    expect(c.asunto).toBe('InnovAccess: completa tu registro en Los <img src=x> "Pinos" & más Bcc: otra@example.com');
    expect(c.asunto).not.toMatch(/[\r\n]/);
    expect(c.html).not.toContain('<img');
    expect(c.html).toContain('Los &lt;img src=x&gt; &quot;Pinos&quot; &amp; más Bcc: otra@example.com');
  });
});
