'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { formatarMoeda } from '../inicio/formato';
import { Botao } from '../ui/botao';
import { Card } from '../ui/card';
import { Icone } from '../ui/icone';
import {
  centavosTextoParaBigInt,
  ErroDaConsultaDoAtleta,
  formatarVencimentoCivil,
  listarCobrancasDoAtleta,
  type CobrancaDoAtleta,
} from './cobrancas-do-atleta-api';
import { SeloDaCobranca } from './selo-da-cobranca';

// A11 · Cobranças (change financeiro-pix, tarefa 3.2): a lista própria
// do atleta autenticado, em qualquer estado persistido, na ordem da API
// (vencimento, id). Cada item abre o detalhe A12 em /cobrancas/{id} e
// mostra título, vencimento civil, valor exato em reais a partir do
// texto de centavos e o selo do estado. Carregamento, vazio, erro com
// retentativa, sessão expirada (401 → login) e acesso restrito (403)
// são estados próprios da lista; nenhum valor inventado preenche item
// ou total — a soma "em aberto" da Home não se repete aqui.

type Tela = 'carregando' | 'pronto' | 'sessao' | 'restrito' | 'erro';

function linhaDoVencimento(cobranca: CobrancaDoAtleta): string {
  const vencimento = formatarVencimentoCivil(cobranca.vencimento);
  if (cobranca.status === 'overdue') {
    return `Venceu em ${vencimento}`;
  }
  if (cobranca.status === 'open') {
    return `Vence em ${vencimento}`;
  }
  return `Vencimento em ${vencimento}`;
}

export function ListaDeCobrancas() {
  const router = useRouter();
  const [tela, setTela] = useState<Tela>('carregando');
  const [cobrancas, setCobrancas] = useState<CobrancaDoAtleta[]>([]);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        const lidas = await listarCobrancasDoAtleta();
        if (!ativo) {
          return;
        }
        setCobrancas(lidas);
        setTela('pronto');
      } catch (erro) {
        if (!ativo) {
          return;
        }
        if (erro instanceof ErroDaConsultaDoAtleta && erro.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        if (erro instanceof ErroDaConsultaDoAtleta && erro.status === 403) {
          setTela('restrito');
          return;
        }
        setTela('erro');
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
  }, [router, tentativa]);

  if (tela === 'carregando') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <h1 className="font-headline text-headline-lg text-on-surface">Cobranças</h1>
        <p
          role="status"
          className="mt-space-4 font-body text-body-lg text-on-surface-variant"
        >
          Carregando as suas cobranças…
        </p>
      </main>
    );
  }

  if (tela === 'sessao') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <h1 className="font-headline text-headline-lg text-on-surface">Cobranças</h1>
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Entre novamente para ver as suas cobranças.
          </p>
          <Link
            href="/login"
            className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
          >
            Entrar
          </Link>
        </Card>
      </main>
    );
  }

  if (tela === 'restrito') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <h1 className="font-headline text-headline-lg text-on-surface">Cobranças</h1>
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Acesso restrito às cobranças
            </h2>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Esta área é reservada aos atletas ativos do clube.
          </p>
        </Card>
      </main>
    );
  }

  if (tela === 'erro') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <h1 className="font-headline text-headline-lg text-on-surface">Cobranças</h1>
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar as cobranças
            </h2>
          </div>
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            Tente novamente em instantes.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={() => {
              setTela('carregando');
              setTentativa((valor) => valor + 1);
            }}
            className="rounded"
          >
            Tentar novamente
          </Botao>
        </Card>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
      <header className="flex items-center justify-between">
        <h1 className="font-headline text-headline-lg text-on-surface">Cobranças</h1>
      </header>

      {cobrancas.length === 0 ? (
        <Card className="flex flex-col items-center gap-space-3 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant">
            <Icone nome="account_balance_wallet" className="text-[26px]" />
          </div>
          <h2 className="font-title text-title-lg text-on-surface">
            Nenhuma cobrança por aqui
          </h2>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Quando o clube publicar uma cobrança para você, ela aparece
            nesta lista.
          </p>
        </Card>
      ) : (
        <ul className="flex flex-col gap-space-3" aria-label="Suas cobranças">
          {cobrancas.map((cobranca) => {
            const valor = centavosTextoParaBigInt(cobranca.valorCentavos);
            return (
              <li key={cobranca.id}>
                <Link
                  href={`/cobrancas/${cobranca.id}`}
                  className="siena-press flex items-center justify-between gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4"
                >
                  <span className="flex min-w-0 flex-col gap-space-1">
                    <span className="font-title text-title-lg text-on-surface">
                      {cobranca.titulo}
                    </span>
                    <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                      {linhaDoVencimento(cobranca)}
                    </span>
                    <SeloDaCobranca status={cobranca.status} />
                  </span>
                  <span className="font-display text-title-lg text-on-surface tabular-nums">
                    {valor === null ? cobranca.valorCentavos : formatarMoeda(valor)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
