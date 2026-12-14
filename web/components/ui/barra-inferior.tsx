'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cx } from '@/lib/cx';

type Variante = 'atleta' | 'admin';

type Item = {
  rotulo: string;
  rota: string;
  icone: string;
  /**
   * Telas auxiliares que pertencem ao contexto do item. Elas mantêm o item
   * ativo para que a barra continue sendo o retorno à área principal.
   */
  contextos?: readonly string[];
};

const ITENS: Record<Variante, Item[]> = {
  atleta: [
    {
      rotulo: 'Início',
      rota: '/inicio',
      icone: 'home',
      contextos: ['/clube', '/notificacoes', '/meu-perfil'],
    },
    { rotulo: 'Agenda', rota: '/agenda', icone: 'calendar_today' },
    { rotulo: 'Treino', rota: '/treino', icone: 'assignment' },
    { rotulo: 'Convocações', rota: '/convocacoes', icone: 'campaign' },
    { rotulo: 'Cobranças', rota: '/cobrancas', icone: 'account_balance_wallet' },
  ],
  admin: [
    {
      rotulo: 'Painel',
      rota: '/admin',
      icone: 'dashboard',
      contextos: ['/admin/cadastros', '/admin/notificacoes', '/admin/etapas'],
    },
    { rotulo: 'Agenda', rota: '/admin/agenda', icone: 'calendar_today' },
    { rotulo: 'Treinos', rota: '/admin/treinos', icone: 'assignment' },
    { rotulo: 'Convocações', rota: '/admin/convocacoes', icone: 'campaign' },
    { rotulo: 'Financeiro', rota: '/admin/financeiro', icone: 'account_balance_wallet' },
  ],
};

type Props = {
  variante: Variante;
  /**
   * Rotas dos módulos já entregues na área. Só elas viram links; as demais
   * posições continuam visíveis, anunciadas como indisponíveis e sem
   * navegação. Cada shell informa a disponibilidade dos seus módulos (D1).
   */
  modulosDisponiveis: readonly string[];
  pendencias?: Partial<Record<string, boolean>>;
};

function pertenceA(rotas: readonly string[] | undefined, caminho: string): boolean {
  if (!rotas) return false;
  return rotas.some(
    (rota) => caminho === rota || caminho.startsWith(`${rota}/`),
  );
}

function estaAtivo(item: Item, caminho: string): boolean {
  if (item.rota === '/admin') {
    // O Painel não ativa nos módulos administrativos futuros (que terão o
    // próprio item), mas permanece ativo nas telas auxiliares do painel.
    return caminho === '/admin' || pertenceA(item.contextos, caminho);
  }

  return (
    caminho === item.rota ||
    caminho.startsWith(`${item.rota}/`) ||
    pertenceA(item.contextos, caminho)
  );
}

export function BarraInferior({
  variante,
  modulosDisponiveis,
  pendencias = {},
}: Props) {
  const caminho = usePathname() ?? '';

  return (
    <nav
      aria-label="Navegação principal"
      className="sticky bottom-0 z-40 mt-auto grid w-full grid-cols-5 border-t border-outline bg-surface-container/95 px-space-2 pt-space-2 pb-[calc(8px+env(safe-area-inset-bottom))] backdrop-blur-md"
    >
      {ITENS[variante].map((item) => {
        const disponivel = modulosDisponiveis.includes(item.rota);
        const ativo = disponivel && estaAtivo(item, caminho);
        const comPendencia = disponivel && pendencias[item.rota] === true;

        if (!disponivel) {
          return (
            <span
              key={item.rota}
              aria-disabled="true"
              className="flex min-h-[44px] flex-col items-center justify-center gap-1 py-1 text-on-surface-variant/70"
            >
              <span
                aria-hidden="true"
                className="flex items-center justify-center rounded-full px-space-3 py-1"
              >
                <span className="material-symbols-outlined text-[20px]">
                  {item.icone}
                </span>
              </span>
              <span className="font-label text-[11px] font-semibold">
                {item.rotulo}
              </span>
              <span className="sr-only">, indisponível nesta versão</span>
            </span>
          );
        }

        return (
          <Link
            key={item.rota}
            href={item.rota}
            tabIndex={0}
            aria-current={ativo ? 'page' : undefined}
            aria-label={comPendencia ? `${item.rotulo}, com pendência` : undefined}
            className={cx(
              'siena-press flex min-h-[44px] flex-col items-center justify-center gap-1 py-1',
              ativo ? 'text-carmim-600' : 'text-on-surface-variant',
              comPendencia && 'relative',
            )}
          >
            <span
              className={cx(
                'flex items-center justify-center rounded-full px-space-3 py-1',
                ativo && 'bg-carmim-100',
                comPendencia && 'relative',
              )}
            >
              <span aria-hidden="true" className="material-symbols-outlined text-[20px]">
                {item.icone}
              </span>
              {comPendencia && (
                <span className="absolute top-0.5 right-2 h-2 w-2 rounded-full bg-carmim-600" />
              )}
            </span>
            <span
              className={cx(
                'font-label text-[11px]',
                ativo ? 'font-bold' : 'font-semibold',
              )}
            >
              {item.rotulo}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
