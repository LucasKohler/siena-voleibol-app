'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { iniciaisDoNome } from '@/components/treinos/formato';
import {
  ErroDaConsultaDaAgenda,
  listarAniversarios,
  type Aniversariante,
  type Aniversarios,
} from './agenda-do-atleta-api';
import { CabecalhoDaAgenda } from './cabecalho-da-agenda';
import { nomeDoMes } from './formato';

// A10 · Aniversariantes do clube (design, decisões 2, 4 e 6): somente os
// atletas ativos de todo o Siena que fazem aniversário no mês corrente em
// America/Sao_Paulo, com apenas nome, dia e mês — nunca o ano do nascimento
// nem a idade. A ordem é a da API (dia, nome) e o destaque de hoje compara
// os inteiros dia/mês do item com a referência entregue pela própria API:
// quem nasceu em 29 de fevereiro aparece em todo fevereiro, mas só tem
// destaque quando o dia corrente é de fato 29.

type Tela = 'carregando' | 'conteudo' | 'restrito' | 'sessao';

function textoDeCategoriaEPosicao(
  aniversariante: Aniversariante,
): string | null {
  const partes = [
    aniversariante.categoriaNome,
    aniversariante.posicaoPrincipal,
  ].filter((parte): parte is string =>
    typeof parte === 'string' ? parte.trim() !== '' : false,
  );
  return partes.length === 0 ? null : partes.join(' · ');
}

export function PaginaAniversarios() {
  const router = useRouter();
  const [tela, setTela] = useState<Tela>('carregando');
  const [dados, setDados] = useState<Aniversarios | null>(null);
  const [erroDaConsulta, setErroDaConsulta] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      setErroDaConsulta(false);
      try {
        const lidos = await listarAniversarios();
        if (!ativo) {
          return;
        }
        setDados(lidos);
        setTela('conteudo');
      } catch (erro) {
        if (!ativo) {
          return;
        }
        if (erro instanceof ErroDaConsultaDaAgenda && erro.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        if (erro instanceof ErroDaConsultaDaAgenda && erro.status === 403) {
          setTela('restrito');
          return;
        }
        setErroDaConsulta(true);
        setTela('conteudo');
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // A releitura acontece pelo botão "Tentar novamente"; o roteador não
    // entra nas dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa]);

  if (tela === 'sessao') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <CabecalhoDaAgenda aba="aniversarios" />
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Entre novamente para ver os aniversariantes do clube.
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
        <CabecalhoDaAgenda aba="aniversarios" />
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Acesso restrito aos aniversariantes
            </h2>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Esta área é reservada aos atletas ativos do clube.
          </p>
        </Card>
      </main>
    );
  }

  const aniversariantes = dados?.aniversariantes ?? [];
  const aniversariantesDeHoje =
    dados === null
      ? []
      : aniversariantes.filter(
          (aniversariante) =>
            aniversariante.dia === dados.hoje &&
            aniversariante.mes === dados.mes,
        );
  const aniversariantesDoMes =
    dados === null
      ? []
      : aniversariantes.filter(
          (aniversariante) =>
            !(
              aniversariante.dia === dados.hoje &&
              aniversariante.mes === dados.mes
            ),
        );
  const mesSeguinte = dados?.mesSeguinte ?? [];
  const proximoMes =
    dados === null ? 1 : dados.mes === 12 ? 1 : dados.mes + 1;

  return (
    <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
      <CabecalhoDaAgenda aba="aniversarios" />

      {tela === 'carregando' && (
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando os aniversariantes…
        </p>
      )}

      {erroDaConsulta && (
        <Card className="flex flex-col items-start gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar os aniversariantes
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
          >
            Tentar novamente
          </Botao>
        </Card>
      )}

      {tela === 'conteudo' && !erroDaConsulta && dados !== null && (
        <>
          <div className="flex flex-col gap-space-1">
            <h2 className="font-headline text-headline-md text-on-surface">
              Aniversariantes de {nomeDoMes(dados.mes)}
            </h2>
            <p className="font-body text-body-sm text-on-surface-variant">
              Atletas ativos do Siena que fazem aniversário neste mês.
            </p>
          </div>

          {dados.aniversariantes.length === 0 ? (
            <Card className="flex flex-col items-center gap-space-3 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant">
                <Icone nome="cake" className="text-[26px]" />
              </div>
              <h2 className="font-title text-title-lg text-on-surface">
                Nenhum aniversariante neste mês
              </h2>
              <p className="font-body text-body-lg text-pretty text-on-surface-variant">
                Quando um atleta ativo do clube fizer aniversário neste mês,
                o nome aparece aqui.
              </p>
            </Card>
          ) : (
            <>
              {aniversariantesDeHoje.length > 0 && (
                <section
                  aria-label="Aniversariantes de hoje"
                  className="flex flex-col gap-space-3 rounded-lg border border-ouro/25 bg-ouro-suave p-space-4"
                >
                  {aniversariantesDeHoje.map((aniversariante, indice) => {
                    const meta = textoDeCategoriaEPosicao(aniversariante);
                    return (
                      <div
                        key={`hoje-${aniversariante.dia}-${aniversariante.nome}-${indice}`}
                        className="flex items-center gap-space-3"
                      >
                        <span
                          aria-hidden="true"
                          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-carmim-600 font-headline text-headline-md text-on-primary ring-2 ring-ouro"
                        >
                          {iniciaisDoNome(aniversariante.nome)}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex flex-wrap items-center gap-space-1 font-label text-label-sm font-bold uppercase tracking-wide text-ouro">
                            <span>Hoje</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {aniversariante.dia} de{' '}
                              {nomeDoMes(aniversariante.mes)}
                            </span>
                          </span>
                          <span className="truncate font-title text-title-lg text-on-surface">
                            {aniversariante.nome}
                          </span>
                          {meta !== null && (
                            <span className="truncate font-body text-body-sm text-on-surface-variant">
                              {meta}
                            </span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </section>
              )}

              {aniversariantesDoMes.length > 0 && (
                <ul
                  aria-label="Aniversariantes do mês"
                  className="flex flex-col divide-y divide-outline rounded-lg border border-outline bg-surface-container px-space-3"
                >
                  {aniversariantesDoMes.map((aniversariante, indice) => {
                    const meta = textoDeCategoriaEPosicao(aniversariante);
                    return (
                      <li
                        key={`${aniversariante.dia}-${aniversariante.nome}-${indice}`}
                        className="flex min-h-[56px] items-center gap-space-3 py-space-2"
                      >
                        <span
                          aria-hidden="true"
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-container-low font-label text-label-lg font-bold text-on-surface-variant"
                        >
                          {iniciaisDoNome(aniversariante.nome)}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate font-label text-label-lg text-on-surface">
                            {aniversariante.nome}
                          </span>
                          <span className="truncate font-body text-body-sm text-on-surface-variant">
                            {aniversariante.dia} de{' '}
                            {nomeDoMes(aniversariante.mes)}
                          </span>
                          {meta !== null && (
                            <span className="truncate font-body text-body-sm text-on-surface-variant">
                              {meta}
                            </span>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}

          {mesSeguinte.length > 0 && (
            <section
              aria-label="Aniversariantes do mês seguinte"
              className="flex flex-col gap-space-2"
            >
              <div className="flex flex-col gap-space-1">
                <span className="font-label text-label-sm font-bold uppercase tracking-wide text-on-surface-variant">
                  Mês seguinte
                </span>
                <h3 className="font-headline text-headline-md text-on-surface">
                  Aniversariantes de {nomeDoMes(proximoMes)}
                </h3>
              </div>
              <ul
                aria-label="Aniversariantes do mês seguinte"
                className="flex flex-col divide-y divide-outline rounded-lg border border-outline bg-surface-container px-space-3"
              >
                {mesSeguinte.map((aniversariante, indice) => {
                  const meta = textoDeCategoriaEPosicao(aniversariante);
                  return (
                    <li
                      key={`seguinte-${aniversariante.dia}-${aniversariante.nome}-${indice}`}
                      className="flex min-h-[56px] items-center gap-space-3 py-space-2"
                    >
                      <span
                        aria-hidden="true"
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-container-low font-label text-label-lg font-bold text-on-surface-variant"
                      >
                        {iniciaisDoNome(aniversariante.nome)}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-label text-label-lg text-on-surface">
                          {aniversariante.nome}
                        </span>
                        <span className="truncate font-body text-body-sm text-on-surface-variant">
                          {aniversariante.dia} de{' '}
                          {nomeDoMes(aniversariante.mes)}
                        </span>
                        {meta !== null && (
                          <span className="truncate font-body text-body-sm text-on-surface-variant">
                            {meta}
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  );
}
