import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RegistrarSW } from '../registrar-sw';

function mockarServiceWorker() {
  const registrar = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: registrar },
  });
  return registrar;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('Service worker registrado em produção', () => {
  it('Registro em produção', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const registrar = mockarServiceWorker();

    render(<RegistrarSW />);

    expect(registrar).toHaveBeenCalledTimes(1);
    expect(registrar).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });

  it('Sem registro em desenvolvimento', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const registrar = mockarServiceWorker();

    render(<RegistrarSW />);

    expect(registrar).not.toHaveBeenCalled();
  });

  it('Falha no registro não gera rejeição não tratada', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rejeicoes: unknown[] = [];
    const aoRejeitar = (motivo: unknown) => rejeicoes.push(motivo);
    process.on('unhandledRejection', aoRejeitar);
    const registrar = vi.fn(() => Promise.reject(new Error('registro recusado')));
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register: registrar },
    });

    try {
      render(<RegistrarSW />);
      // Dá tempo para um eventual unhandledRejection ser disparado.
      await new Promise((resolver) => setTimeout(resolver, 0));

      expect(registrar).toHaveBeenCalledTimes(1);
      expect(rejeicoes).toHaveLength(0);
      expect(erroConsole).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', aoRejeitar);
    }
  });

  it('Navegador sem suporte', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => render(<RegistrarSW />)).not.toThrow();

    expect('serviceWorker' in navigator).toBe(false);
    expect(erroConsole).not.toHaveBeenCalled();
  });
});
