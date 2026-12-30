import type { Correo } from '../../comun/correo';
import { fechaHora } from '../../comun/fecha-hora';

const ENTIDADES_HTML: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapar = (v: string): string => v.replace(/[&<>"']/g, (x) => ENTIDADES_HTML[x]);
/** En una sola línea y sin caracteres de control: el nombre de la privada va en el asunto. */
const enUnaLinea = (v: string): string => v.replace(/[\p{C}\s]+/gu, ' ').trim();

export interface DatosCorreoPreRegistro {
  para: string;
  privada: string;
  zona: string;
  /** Origen de la web. */
  origen: string;
  token: string;
  venceEn: Date;
}

/**
 * El correo con el enlace del pre-registro (spec 051, E4; SCRUM-61). No lleva nombre de la persona, unidad ni ningún otro dato: solo la privada, el
 * enlace y cuándo vence. El enlace es el mismo del QR, con el token tras `#` para que no llegue a ningún servidor.
 */
export function correoDePreRegistro(d: DatosCorreoPreRegistro): Correo {
  const privada = enUnaLinea(d.privada);
  const enlace = `${d.origen}/registro#${d.token}`;
  const vence = `El enlace vence el ${fechaHora(d.venceEn, d.zona)}.`;
  const intro = `Para completar tu alta en ${privada}, llena tu registro desde tu celular.`;
  const codigo = 'Al terminar verás un código de 6 dígitos: preséntalo en la caja.';
  const ajeno = 'Si no lo pediste, ignora este mensaje y no compartas el enlace.';
  return {
    para: d.para,
    asunto: `InnovAccess: completa tu registro en ${privada}`,
    texto: ['Hola.', intro, `Abre este enlace para continuar:\n${enlace}`, vence, codigo, ajeno, 'InnovAccess'].join('\n\n'),
    html: [
      '<!doctype html><html lang="es"><body style="font-family:sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a">',
      '<p>Hola.</p>',
      `<p>${escapar(intro)}</p>`,
      `<p><a href="${escapar(enlace)}" style="display:inline-block;padding:12px 24px;background:#1a4fd6;color:#ffffff;text-decoration:none;border-radius:8px">Continuar registro</a></p>`,
      `<p>${escapar(vence)}</p>`,
      `<p>${codigo}</p>`,
      `<p>Si el botón no abre, copia esta dirección en tu navegador:<br><span style="word-break:break-all">${escapar(enlace)}</span></p>`,
      `<p>${ajeno}</p>`,
      '<p>InnovAccess</p>',
      '</body></html>',
    ].join(''),
  };
}
