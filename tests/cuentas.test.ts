import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountEmail } from '@/utils/email-templates';
import { abrir, huella, sellar } from '@/utils/enlaces';
import { puedeIntentar, puedePedirCorreo } from '@/utils/login-throttle';
import { errorDePassword } from '@/utils/password';
import { db, LoginAttempt } from 'astro:db';
import { resetDb } from './support/astro-db';

beforeEach(async () => {
  vi.stubEnv('AUTH_SECRET', 'secreto-de-prueba');
  vi.useRealTimers();
  await resetDb();
});

describe('enlaces por correo', () => {
  const datos = { email: 'ana@ejemplo.com', name: 'Ana Ñúñez' };

  it('abre lo que selló, y no se puede leer sin la llave', () => {
    const token = sellar('confirmar-cuenta', datos, 60);
    expect(abrir('confirmar-cuenta', token)).toEqual(datos);
    expect(Buffer.from(token, 'base64url').toString('latin1')).not.toContain('ana@');
    expect(token).toMatch(/^[\w-]+$/); // cabe en una dirección sin escaparse
  });

  it('vence', () => {
    const token = sellar('confirmar-cuenta', datos, 60);
    vi.useFakeTimers({ now: Date.now() + 61 * 60_000 });
    expect(abrir('confirmar-cuenta', token)).toBeNull();
  });

  it('uno para confirmar la cuenta no sirve para cambiar la contraseña', () => {
    expect(abrir('cambiar-contrasena', sellar('confirmar-cuenta', datos, 60))).toBeNull();
  });

  it('modificado, de otra llave o basura: no abre y no truena', () => {
    const token = sellar('confirmar-cuenta', datos, 60);
    for (let i = 0; i < token.length; i += 7) {
      const otro = token.slice(0, i) + (token[i] === 'A' ? 'B' : 'A') + token.slice(i + 1);
      expect(abrir('confirmar-cuenta', otro)).toBeNull();
    }
    for (const t of ['', 'x', 'a'.repeat(5000), null, undefined, 42, token.slice(0, 20), token + 'AAAA']) {
      expect(abrir('confirmar-cuenta', t)).toBeNull();
    }
    vi.stubEnv('AUTH_SECRET', 'otro');
    expect(abrir('confirmar-cuenta', token)).toBeNull();
  });

  it('la huella cambia con la contraseña', () => {
    expect(huella('$2a$10$uno')).toBe(huella('$2a$10$uno'));
    expect(huella('$2a$10$uno')).not.toBe(huella('$2a$10$dos'));
  });
});

describe('reglas de la contraseña', () => {
  it.each(['Abcdefg1', 'Ñandú2026x', `Aa1${'x'.repeat(69)}`])('acepta %s', p => expect(errorDePassword(p)).toBeNull());
  it.each(['Abc1', 'abcdefg1', 'ABCDEFG1', 'Abcdefgh', `Aa1${'ñ'.repeat(40)}`])('rechaza %s', p => expect(errorDePassword(p)).toBeTruthy());
});

describe('freno de correos', () => {
  it('tres por dirección; el cuarto no sale, y a otra persona no le afecta', async () => {
    for (let i = 0; i < 3; i++) expect(await puedePedirCorreo('ana@x.com', '1.1.1.1')).toBe(true);
    expect(await puedePedirCorreo('ana@x.com', '2.2.2.2')).toBe(false);
    expect(await puedePedirCorreo('luz@x.com', '2.2.2.2')).toBe(true);
  });

  it('diez por lugar, para quien prueba muchos correos', async () => {
    for (let i = 0; i < 10; i++) expect(await puedePedirCorreo(`p${i}@x.com`, '1.1.1.1')).toBe(true);
    expect(await puedePedirCorreo('p11@x.com', '1.1.1.1')).toBe(false);
  });

  it('pedir correos no bloquea la entrada a la cuenta', async () => {
    for (let i = 0; i < 4; i++) await puedePedirCorreo('ana@x.com', '1.1.1.1');
    expect((await puedeIntentar('ana@x.com', '1.1.1.1')).bloqueado).toBe(false);
  });

  it('si la tabla no existe, deja pasar', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(db, 'select').mockImplementation(() => { throw new Error('no such table'); });
    expect(await puedePedirCorreo('ana@x.com', '1.1.1.1')).toBe(true);
    vi.restoreAllMocks();
    expect(await db.select().from(LoginAttempt)).toHaveLength(0);
  });
});

it('el correo escapa lo que lleva', () => {
  const html = accountEmail({ titulo: 'Hola', texto: ['<script>x</script>'], boton: 'Ir', url: 'https://x.co/?a=1&b="2"', nota: '' });
  expect(html).not.toContain('<script>');
  expect(html).toContain('https://x.co/?a=1&amp;b=&quot;2&quot;');
});
