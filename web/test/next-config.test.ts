import { afterEach, describe, expect, it } from 'vitest';
import configuracao from '../next.config';

const apiUrlOriginal = process.env.API_URL;

async function destinoDoProxy(): Promise<string | undefined> {
  const rewrites = await configuracao.rewrites!();
  const regras = Array.isArray(rewrites) ? rewrites : (rewrites.beforeFiles ?? []);
  return regras.find((regra) => regra.source === '/api/:path*')?.destination;
}

afterEach(() => {
  if (apiUrlOriginal === undefined) {
    delete process.env.API_URL;
  } else {
    process.env.API_URL = apiUrlOriginal;
  }
});

describe('proxy da API', () => {
  it('encaminha /api para API_URL', async () => {
    process.env.API_URL = 'http://api.exemplo:9090';
    await expect(destinoDoProxy()).resolves.toBe('http://api.exemplo:9090/api/:path*');
  });

  it('usa http://localhost:8080 sem API_URL', async () => {
    delete process.env.API_URL;
    await expect(destinoDoProxy()).resolves.toBe('http://localhost:8080/api/:path*');
  });

  it('usa http://localhost:8080 com API_URL vazia', async () => {
    process.env.API_URL = '';
    await expect(destinoDoProxy()).resolves.toBe('http://localhost:8080/api/:path*');
  });

  it('remove barras finais de API_URL', async () => {
    process.env.API_URL = 'http://x:9/';
    await expect(destinoDoProxy()).resolves.toBe('http://x:9/api/:path*');
  });
});
