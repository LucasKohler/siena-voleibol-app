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

  it('Navegador sem suporte', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => render(<RegistrarSW />)).not.toThrow();

    expect('serviceWorker' in navigator).toBe(false);
    expect(erroConsole).not.toHaveBeenCalled();
  });
});
