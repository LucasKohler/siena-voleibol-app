import Image from 'next/image';
import Link from 'next/link';
import escudo from '../../../assets/images/escudo_ae_siena.png';
import { cx } from '@/lib/cx';

// Cabeçalho comum de A09/A10: o título da Agenda com o atalho para O Clube,
// como nas demais telas do atleta, e a navegação entre o calendário a
// lista do mês e os aniversariantes. A aba aberta fica marcada para
// tecnologia assistiva; a barra inferior continua ativa em /agenda e nos
// seus subcaminhos.
export type AbaDaAgenda = 'calendario' | 'aniversarios';

const ABAS: { valor: AbaDaAgenda; rotulo: string; rota: string }[] = [
  { valor: 'calendario', rotulo: 'Competições', rota: '/agenda' },
  { valor: 'aniversarios', rotulo: 'Aniversários', rota: '/agenda/aniversarios' },
];

export function CabecalhoDaAgenda({ aba }: { aba: AbaDaAgenda }) {
  return (
    <header className="flex flex-col gap-space-4">
      <div className="flex items-center justify-between">
        <h1 className="font-headline text-headline-lg text-on-surface">Agenda</h1>
        <Link
          href="/clube"
          aria-label="Abrir O Clube"
          className="siena-press flex h-11 w-11 items-center justify-center rounded-full border border-outline bg-surface-container p-0.5"
        >
          <Image
            src={escudo}
            alt=""
            className="h-full w-full rounded-full object-contain"
          />
        </Link>
      </div>
      <nav
        aria-label="Seções da agenda"
        className="grid grid-cols-2 gap-space-1 rounded-full border border-outline bg-surface-container-low p-space-1"
      >
        {ABAS.map((item) => {
          const ativa = item.valor === aba;
          return (
            <Link
              key={item.valor}
              href={item.rota}
              aria-current={ativa ? 'page' : undefined}
              className={cx(
                'siena-press flex min-h-[44px] items-center justify-center rounded-full font-label text-label-lg',
                ativa
                  ? 'bg-carmim-600 font-bold text-on-primary'
                  : 'font-semibold text-on-surface-variant',
              )}
            >
              {item.rotulo}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
