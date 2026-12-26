import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useRevalidacao } from '@/lib/use-revalidacao';

const MINUTO = 60_000;

let visibilidade: DocumentVisibilityState = 'visible';

function mudarVisibilidade(estado: DocumentVisibilityState) {
  visibilidade = estado;
  fireEvent(document, new Event('visibilitychange'));
}

function voltarAoApp() {
  window.dispatchEvent(new Event('pageshow'));
  window.dispatchEvent(new Event('focus'));
  mudarVisibilidade('visible');
}

describe('useRevalidacao', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    visibilidade = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibilidade);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('não busca ao montar nem na abertura da página', () => {
    const revalidar = vi.fn();
    renderHook(() => useRevalidacao(revalidar));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(revalidar).not.toHaveBeenCalled();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(revalidar).toHaveBeenCalledTimes(1);
  });

  it('junta os eventos da mesma volta e atende cada volta separada', () => {
    const revalidar = vi.fn();
    renderHook(() => useRevalidacao(revalidar));
    voltarAoApp();
    vi.advanceTimersByTime(999);
    window.dispatchEvent(new Event('focus'));
    expect(revalidar).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    voltarAoApp();
    expect(revalidar).toHaveBeenCalledTimes(2);
  });

  it('ignora eventos com a página escondida', () => {
    const revalidar = vi.fn();
    renderHook(() => useRevalidacao(revalidar));
    mudarVisibilidade('hidden');
    window.dispatchEvent(new Event('focus'));
    expect(revalidar).not.toHaveBeenCalled();
    voltarAoApp();
    expect(revalidar).toHaveBeenCalledTimes(1);
  });

  it('só ouve o histórico quando pedido', () => {
    const semHistorico = vi.fn();
    const comHistorico = vi.fn();
    renderHook(() => useRevalidacao(semHistorico));
    renderHook(() => useRevalidacao(comHistorico, { historico: true }));
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(semHistorico).not.toHaveBeenCalled();
    expect(comHistorico).toHaveBeenCalledTimes(1);
  });

  it('usa sempre a função da última renderização', () => {
    const antiga = vi.fn();
    const nova = vi.fn();
    const { rerender } = renderHook(({ f }) => useRevalidacao(f), { initialProps: { f: antiga } });
    rerender({ f: nova });
    voltarAoApp();
    expect(antiga).not.toHaveBeenCalled();
    expect(nova).toHaveBeenCalledTimes(1);
  });

  it('busca periodicamente só com a tela visível', () => {
    const revalidar = vi.fn();
    renderHook(() => useRevalidacao(revalidar, { intervaloMs: MINUTO }));
    vi.advanceTimersByTime(2 * MINUTO);
    expect(revalidar).toHaveBeenCalledTimes(2);
    mudarVisibilidade('hidden');
    vi.advanceTimersByTime(5 * MINUTO);
    expect(revalidar).toHaveBeenCalledTimes(2);
    voltarAoApp();
    expect(revalidar).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(MINUTO);
    expect(revalidar).toHaveBeenCalledTimes(4);
  });

  it('retoma o ciclo quando a tela some e volta em menos de 1 segundo', () => {
    const revalidar = vi.fn();
    renderHook(() => useRevalidacao(revalidar, { intervaloMs: MINUTO }));
    voltarAoApp();
    vi.advanceTimersByTime(300);
    mudarVisibilidade('hidden');
    mudarVisibilidade('visible');
    expect(revalidar).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MINUTO);
    expect(revalidar).toHaveBeenCalledTimes(2);
  });

  it('pausa depois de 10 minutos parada e retoma na primeira interação', () => {
    const revalidar = vi.fn();
    renderHook(() => useRevalidacao(revalidar, { intervaloMs: MINUTO }));
    vi.advanceTimersByTime(60 * MINUTO);
    expect(revalidar).toHaveBeenCalledTimes(9);

    fireEvent.pointerDown(document.body);
    expect(revalidar).toHaveBeenCalledTimes(10);
    fireEvent.keyDown(document.body, { key: 'a' });
    expect(revalidar).toHaveBeenCalledTimes(10);
    vi.advanceTimersByTime(MINUTO);
    expect(revalidar).toHaveBeenCalledTimes(11);
  });

  it('busca uma vez quando o clique que retoma também devolve o foco', () => {
    const revalidar = vi.fn();
    renderHook(() => useRevalidacao(revalidar, { intervaloMs: MINUTO }));
    vi.advanceTimersByTime(11 * MINUTO);
    revalidar.mockClear();
    fireEvent.pointerDown(document.body);
    window.dispatchEvent(new Event('focus'));
    expect(revalidar).toHaveBeenCalledTimes(1);
  });

  it('continua enquanto há interação', () => {
    const revalidar = vi.fn();
    renderHook(() => useRevalidacao(revalidar, { intervaloMs: MINUTO }));
    for (let i = 0; i < 4; i += 1) {
      vi.advanceTimersByTime(5 * MINUTO);
      fireEvent.scroll(document.body);
    }
    expect(revalidar).toHaveBeenCalledTimes(20);
  });

  it('para tudo ao desmontar', () => {
    const revalidar = vi.fn();
    const { unmount } = renderHook(() =>
      useRevalidacao(revalidar, { intervaloMs: MINUTO, historico: true }),
    );
    unmount();
    vi.advanceTimersByTime(5 * MINUTO);
    voltarAoApp();
    window.dispatchEvent(new PopStateEvent('popstate'));
    fireEvent.pointerDown(document.body);
    expect(revalidar).not.toHaveBeenCalled();
  });
});
