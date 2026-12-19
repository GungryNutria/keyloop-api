import { createHash } from 'node:crypto';
import { firmar, firmaValida, tokenDeBot } from './bot-firma';

describe('firma X-Hub-Signature-256 (spec 022, AC-1)', () => {
  const cuerpo = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
  const secreto = 'app-secret-de-prueba';

  it('vale con el HMAC-SHA256 del cuerpo crudo (hex en mayúsculas también)', () => {
    expect(firmaValida(cuerpo, firmar(cuerpo, secreto), secreto)).toBe(true);
    expect(firmaValida(cuerpo, firmar(cuerpo, secreto).toUpperCase().replace('SHA256=', 'sha256='), secreto)).toBe(true);
  });

  it('no vale con otro cuerpo (un byte), otro secreto, sin cabecera, sin secreto o con formato raro', () => {
    const f = firmar(cuerpo, secreto);
    expect(firmaValida(Buffer.from(`${cuerpo.toString()} `), f, secreto)).toBe(false);
    expect(firmaValida(cuerpo, firmar(cuerpo, 'otro'), secreto)).toBe(false);
    expect(firmaValida(cuerpo, undefined, secreto)).toBe(false);
    expect(firmaValida(cuerpo, f, null)).toBe(false);
    for (const raro of ['sha1=abc', f.slice(0, -2), 'sha256=', `${f}00`, f.replace('sha256=', '')]) expect(firmaValida(cuerpo, raro, secreto)).toBe(false);
  });
});

describe('tokenDeBot', () => {
  const h = (x: string) => createHash('sha256').update(x).digest('hex');
  it('encuentra el índice del token (el vigente o el que se rota) o -1', () => {
    expect(tokenDeBot('nuevo', [h('viejo'), h('nuevo')])).toBe(1);
    expect(tokenDeBot('viejo', [h('viejo'), h('nuevo')])).toBe(0);
    expect(tokenDeBot('otro', [h('viejo')])).toBe(-1);
    expect(tokenDeBot('otro', [])).toBe(-1);
  });
});
