'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cx } from '@/lib/cx';

type Variante = 'atleta' | 'admin';

type Item = {
  rotulo: string;
  rota: string;
  icone: string;
};

const ITENS: Record<Variante, Item[]> = {
  atleta: [
    { rotulo: 'Início', rota: '/inicio', icone: 'home' },
    { rotulo: 'Agenda', rota: '/agenda', icone: 'calendar_today' },
    { rotulo: 'Treino', rota: '/treino', icone: 'assignment' },
    { rotulo: 'Convocações', rota: '/convocacoes', icone: 'campaign' },
    { rotulo: 'Cobranças', rota: '/cobrancas', icone: 'account_balance_wallet' },
  ],
  admin: [
    { rotulo: 'Painel', rota: '/admin', icone: 'dashboard' },
    { rotulo: 'Agenda', rota: '/admin/agenda', icone: 'calendar_today' },
    { rotulo: 'Treinos', rota: '/admin/treinos', icone: 'assignment' },
    { rotulo: 'Convocações', rota: '/admin/convocacoes', icone: 'campaign' },
    { rotulo: 'Financeiro', rota: '/admin/financeiro', icone: 'account_balance_wallet' },
  ],
};

type Props = {
  variante: Variante;
  pendencias?: Partial<Record<string, boolean>>;
};

function estaAtivo(rota: string, caminho: string): boolean {
  if (rota === '/admin') return caminho === '/admin';
  return caminho === rota || caminho.startsWith(`${rota}/`);
}

export function BarraInferior({ variante, pendencias = {} }: Props) {
  const caminho = usePathname() ?? '';

  return (
    <nav
      aria-label="Navegação principal"
      className="sticky bottom-0 mt-auto w-full bg-surface-container/95 backdrop-blur-md border-t border-outline px-space-2 py-space-2 grid grid-cols-5 z-40"
    >
      {ITENS[variante].map((item) => {
        const ativo = estaAtivo(item.rota, caminho);
        const comPendencia = pendencias[item.rota] === true;

        return (
          <Link
            key={item.rota}
            href={item.rota}
            aria-current={ativo ? 'page' : undefined}
            aria-label={comPendencia ? `${item.rotulo}, com pendência` : undefined}
            className={cx(
              'siena-press flex flex-col items-center gap-1 py-1',
              ativo ? 'text-carmim-600' : 'text-on-surface-variant',
              comPendencia && 'relative',
            )}
          >
            <span
              className={cx(
                'px-space-3 py-1 rounded-full flex items-center justify-center',
                ativo && 'bg-carmim-100',
                comPendencia && 'relative',
              )}
            >
              <span aria-hidden="true" className="material-symbols-outlined text-[20px]">
                {item.icone}
              </span>
              {comPendencia && (
                <span className="absolute top-0.5 right-2 w-2 h-2 rounded-full bg-carmim-600" />
              )}
            </span>
            <span className={cx('font-label text-[11px]', ativo ? 'font-bold' : 'font-semibold')}>
              {item.rotulo}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
