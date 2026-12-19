'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import escudo from '../../../assets/images/escudo_ae_siena.png';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { AvatarDoMembro } from './avatar-do-membro';

// A19 · O Clube — Perfil, conforme screens/a19-o-clube-perfil/
// OClubePerfil.html e D3. A ficha é lida de
// GET /api/atleta/clube/membros/{tipo}/{id}, que reaplica o recorte da
// categoria da sessão e responde o mesmo 404 para membro inacessível. A
// interface mostra só os campos da projeção do tipo: atleta tem posições,
// camisa opcional e aniversário em dia/mês; comissão tem a função do clube.
// Indicadores de frequência, convocações e ano de entrada só aparecem quando
// a API os fornece. O contato é um link para o destino interno de WhatsApp,
// presente apenas quando a ficha informa que há contato; o telefone nunca
// entra na página. Ano de nascimento, idade, e-mail e telefone não aparecem.

type CategoriaDaFicha = {
  id: string;
  name: string;
};

type FichaDoAtleta = {
  id: string;
  name: string;
  category: CategoriaDaFicha;
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
  birth_day: number;
  birth_month: number;
  has_whatsapp_contact: boolean;
  frequencia_treinos_percentual?: number | null;
  total_convocacoes?: number | null;
  ano_entrada?: number | null;
};

type FichaDaComissao = {
  id: string;
  name: string;
  category: CategoriaDaFicha;
  function_label: string;
  ano_entrada?: number | null;
};

type Conteudo =
  | { tipo: 'atleta'; ficha: FichaDoAtleta }
  | { tipo: 'comissao'; ficha: FichaDaComissao };

type Tela =
  | 'carregando'
  | 'ficha'
  | 'nao-encontrado'
  | 'restrito'
  | 'sessao'
  | 'erro';

type Indicador = {
  valor: string;
  rotulo: string;
};

function ehCategoria(valor: unknown): valor is CategoriaDaFicha {
  if (valor === null || typeof valor !== 'object') {
    return false;
  }
  const categoria = valor as Record<string, unknown>;
  return (
    typeof categoria.id === 'string' && typeof categoria.name === 'string'
  );
}

function ehNumeroOuAusente(valor: unknown): boolean {
  return valor === undefined || valor === null || typeof valor === 'number';
}

function ehFichaDoAtleta(valor: unknown): valor is FichaDoAtleta {
  if (valor === null || typeof valor !== 'object') {
    return false;
  }
  const ficha = valor as Record<string, unknown>;
  return (
    typeof ficha.id === 'string' &&
    typeof ficha.name === 'string' &&
    ehCategoria(ficha.category) &&
    typeof ficha.primary_position === 'string' &&
    (ficha.secondary_position === null ||
      typeof ficha.secondary_position === 'string') &&
    (ficha.jersey_number === null ||
      typeof ficha.jersey_number === 'number') &&
    typeof ficha.birth_day === 'number' &&
    typeof ficha.birth_month === 'number' &&
    typeof ficha.has_whatsapp_contact === 'boolean' &&
    ehNumeroOuAusente(ficha.frequencia_treinos_percentual) &&
    ehNumeroOuAusente(ficha.total_convocacoes) &&
    ehNumeroOuAusente(ficha.ano_entrada)
  );
}

function ehFichaDaComissao(valor: unknown): valor is FichaDaComissao {
  if (valor === null || typeof valor !== 'object') {
    return false;
  }
  const ficha = valor as Record<string, unknown>;
  return (
    typeof ficha.id === 'string' &&
    typeof ficha.name === 'string' &&
    ehCategoria(ficha.category) &&
    typeof ficha.function_label === 'string' &&
    ehNumeroOuAusente(ficha.ano_entrada)
  );
}

function posicoesDaFicha(ficha: FichaDoAtleta): string {
  return [ficha.primary_position, ficha.secondary_position]
    .filter(
      (posicao): posicao is string =>
        typeof posicao === 'string' && posicao !== '',
    )
    .join(' · ');
}

function diaEMes(dia: number, mes: number): string {
  return `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}`;
}

function indicadoresDaFicha(conteudo: Conteudo): Indicador[] {
  const indicadores: Indicador[] = [];
  if (conteudo.tipo === 'atleta') {
    const frequencia = conteudo.ficha.frequencia_treinos_percentual;
    if (typeof frequencia === 'number') {
      indicadores.push({
        valor: `${frequencia}%`,
        rotulo: 'Frequência',
      });
    }
    const convocacoes = conteudo.ficha.total_convocacoes;
    if (typeof convocacoes === 'number') {
      indicadores.push({
        valor: String(convocacoes),
        rotulo: 'Convocações',
      });
    }
  }
  const anoEntrada = conteudo.ficha.ano_entrada;
  if (typeof anoEntrada === 'number') {
    indicadores.push({
      valor: String(anoEntrada),
      rotulo: 'No Siena desde',
    });
  }
  return indicadores;
}

type Props = {
  tipo: string;
  id: string;
  emFolha?: boolean;
  aoVoltar?: () => void;
};

export function FichaDoMembro({
  tipo,
  id,
  emFolha = false,
  aoVoltar,
}: Props) {
  const router = useRouter();
  const [tela, setTela] = useState<Tela>('carregando');
  const [conteudo, setConteudo] = useState<Conteudo | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const avisoRef = useRef<HTMLDivElement>(null);
  const carregandoRef = useRef<HTMLParagraphElement>(null);
  const tituloRef = useRef<HTMLHeadingElement>(null);
  const raizDaFolhaRef = useRef<HTMLDivElement>(null);
  const tipoDoMembro = tipo === 'atleta' || tipo === 'comissao' ? tipo : null;
  // Tipo fora do contrato ou identificador vazio não consultam a API: a tela
  // já nasce no mesmo estado de não encontrado, sem setState dentro do efeito.
  const entradaInvalida = tipoDoMembro === null || id === '';
  const telaAtual: Tela = entradaInvalida ? 'nao-encontrado' : tela;

  useEffect(() => {
    if (tipoDoMembro === null || id === '') {
      return;
    }

    let ativo = true;

    async function carregar() {
      try {
        const resposta = await fetch(
          `/api/atleta/clube/membros/${tipoDoMembro}/${encodeURIComponent(id)}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
        if (!ativo) {
          return;
        }

        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        if (resposta.status === 403) {
          setTela('restrito');
          return;
        }
        if (resposta.status === 404) {
          setTela('nao-encontrado');
          return;
        }
        if (!resposta.ok) {
          setTela('erro');
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as {
          member?: unknown;
        } | null;
        if (!ativo) {
          return;
        }

        if (tipoDoMembro === 'atleta') {
          if (!ehFichaDoAtleta(dados?.member)) {
            setTela('erro');
            return;
          }
          setConteudo({ tipo: 'atleta', ficha: dados.member });
        } else {
          if (!ehFichaDaComissao(dados?.member)) {
            setTela('erro');
            return;
          }
          setConteudo({ tipo: 'comissao', ficha: dados.member });
        }
        setTela('ficha');
      } catch {
        if (ativo) {
          setTela('erro');
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // A releitura acontece pelo botão "Tentar novamente"; o router não entra
    // nas dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tipoDoMembro, id, tentativa]);

  useEffect(() => {
    if (!emFolha) {
      return;
    }
    if (telaAtual === 'nao-encontrado' || telaAtual === 'erro') {
      avisoRef.current?.focus();
      return;
    }
    if (tentativa > 0 && telaAtual === 'carregando') {
      carregandoRef.current?.focus();
      return;
    }
    if (tentativa > 0 && telaAtual === 'ficha') {
      tituloRef.current?.focus();
    }
  }, [emFolha, telaAtual, tentativa]);

  function tentarNovamente() {
    if (emFolha) {
      raizDaFolhaRef.current?.focus();
    }
    setTela('carregando');
    setTentativa((valor) => valor + 1);
  }

  function voltarAoDiretorio() {
    if (aoVoltar !== undefined) {
      return (
        <button
          type="button"
          onClick={aoVoltar}
          className="siena-press inline-flex min-h-[44px] w-full items-center justify-center rounded border border-outline bg-surface-container font-label text-label-lg text-on-surface"
        >
          Voltar ao diretório
        </button>
      );
    }
    return (
      <Link
        href="/clube"
        className="siena-press inline-flex min-h-[44px] w-full items-center justify-center rounded border border-outline bg-surface-container font-label text-label-lg text-on-surface"
      >
        Voltar ao diretório
      </Link>
    );
  }

  const indicadores =
    telaAtual === 'ficha' && conteudo !== null
      ? indicadoresDaFicha(conteudo)
      : [];

  const conteudoDaFicha = (
    <>
      {telaAtual === 'carregando' && (
        <p
          ref={carregandoRef}
          role="status"
          tabIndex={-1}
          className="font-body text-body-lg text-on-surface-variant outline-none"
        >
          Carregando a ficha…
        </p>
      )}

      {telaAtual === 'erro' && (
        <Card className="flex w-full flex-col gap-space-3 text-center">
          <div
            ref={avisoRef}
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            tabIndex={-1}
            className="flex w-full flex-col items-center gap-space-3 text-center outline-none"
          >
            <Icone
              nome="cloud_off"
              className="mx-auto text-[26px] text-carmim-600"
            />
            <h1 className="font-title text-title-lg text-on-surface">
              Não foi possível carregar a ficha
            </h1>
            <p className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800">
              Tente novamente em instantes.
            </p>
          </div>
          <Botao
            variante="secundario"
            type="button"
            onClick={tentarNovamente}
            className="rounded"
          >
            Tentar novamente
          </Botao>
          {voltarAoDiretorio()}
        </Card>
      )}

      {telaAtual === 'nao-encontrado' && (
        <Card className="flex w-full flex-col items-center gap-space-3 text-center">
          <div
            ref={avisoRef}
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            tabIndex={-1}
            className="flex w-full flex-col items-center gap-space-3 text-center outline-none"
          >
            <Icone
              nome="person_off"
              className="text-[26px] text-on-surface-variant"
            />
            <h1 className="font-title text-title-lg text-on-surface">
              Membro não encontrado
            </h1>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Essa ficha não está disponível na sua categoria.
            </p>
          </div>
          {voltarAoDiretorio()}
        </Card>
      )}

      {telaAtual === 'sessao' && (
        <Card className="flex w-full flex-col gap-space-3 text-center">
          <h1 className="font-title text-title-lg text-on-surface">
            Sua sessão expirou
          </h1>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Entre novamente para ver a ficha do membro.
          </p>
          <Link
            href="/login"
            className="siena-press inline-flex min-h-[44px] items-center justify-center font-label text-label-lg text-carmim-600"
          >
            Entrar
          </Link>
        </Card>
      )}

      {telaAtual === 'restrito' && (
        <Card className="flex w-full flex-col gap-space-3 text-center">
          <Icone
            nome="lock"
            className="mx-auto text-[22px] text-carmim-600"
          />
          <h1 className="font-title text-title-lg text-on-surface">
            Acesso restrito ao Clube
          </h1>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Esta ficha é reservada aos atletas ativos do clube.
          </p>
          <Link
            href="/"
            className="siena-press inline-flex min-h-[44px] items-center justify-center font-label text-label-lg text-carmim-600"
          >
            Voltar à entrada
          </Link>
        </Card>
      )}

      {telaAtual === 'ficha' && conteudo !== null && (
        <>
          <AvatarDoMembro
            nome={conteudo.ficha.name}
            className="h-20 w-20 font-headline text-headline-lg ring-4 ring-surface"
          />

          <div className="flex flex-col items-center gap-space-1 text-center">
            <h1
              ref={tituloRef}
              tabIndex={-1}
              className="font-headline text-headline-lg text-on-surface outline-none"
            >
              {conteudo.ficha.name}
            </h1>
            <span className="rounded-full bg-carmim-100 px-space-3 py-1 font-label text-label-lg text-carmim-600">
              {conteudo.ficha.category.name}
            </span>
          </div>

          {indicadores.length > 0 && (
            <div className="flex w-full gap-space-3">
              {indicadores.map((indicador) => (
                <div
                  key={indicador.rotulo}
                  className="flex flex-1 flex-col items-center gap-0.5 rounded-lg bg-surface p-space-3 text-center"
                >
                  <span className="font-headline text-headline-md text-on-surface tabular-nums">
                    {indicador.valor}
                  </span>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {indicador.rotulo}
                  </span>
                </div>
              ))}
            </div>
          )}

          {conteudo.tipo === 'atleta' ? (
            <>
              <div className="flex w-full gap-space-3">
                <div className="flex flex-1 flex-col items-center gap-0.5 rounded-lg bg-surface p-space-3 text-center">
                  <span className="font-label text-label-sm uppercase text-on-surface-variant">
                    Posições
                  </span>
                  <span className="font-title text-[16px] text-on-surface">
                    {posicoesDaFicha(conteudo.ficha)}
                  </span>
                </div>
                {conteudo.ficha.jersey_number !== null && (
                  <div className="flex flex-1 flex-col items-center gap-0.5 rounded-lg bg-surface p-space-3 text-center">
                    <span className="font-label text-label-sm uppercase text-on-surface-variant">
                      Camisa
                    </span>
                    <span className="font-headline text-headline-md text-on-surface tabular-nums">
                      {conteudo.ficha.jersey_number}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex w-full items-center gap-space-3 rounded-md bg-ouro-suave px-space-4 py-space-3 text-ouro">
                <Icone nome="cake" className="text-[20px]" />
                <span className="font-label text-label-lg text-on-surface tabular-nums">
                  Aniversário em{' '}
                  {diaEMes(
                    conteudo.ficha.birth_day,
                    conteudo.ficha.birth_month,
                  )}
                </span>
              </div>

              {conteudo.ficha.has_whatsapp_contact && (
                <a
                  href={`/api/atleta/clube/membros/atleta/${encodeURIComponent(conteudo.ficha.id)}/whatsapp`}
                  className="siena-press flex min-h-[52px] w-full items-center justify-center gap-space-2 rounded border border-outline bg-surface-container px-space-5 text-on-surface"
                >
                  <Icone
                    nome="chat_bubble_outline"
                    className="text-[20px]"
                  />
                  <span className="font-label text-label-lg">
                    Mandar mensagem no WhatsApp
                  </span>
                </a>
              )}
            </>
          ) : (
            <div className="flex w-full flex-col items-center gap-0.5 rounded-lg bg-surface p-space-4 text-center">
              <span className="font-label text-label-sm uppercase text-on-surface-variant">
                Função
              </span>
              <span className="font-title text-title-lg text-on-surface">
                {conteudo.ficha.function_label}
              </span>
            </div>
          )}

          {voltarAoDiretorio()}
        </>
      )}
    </>
  );

  if (emFolha) {
    return (
      <div
        ref={raizDaFolhaRef}
        tabIndex={-1}
        className="flex w-full flex-col items-center gap-space-4 text-on-surface outline-none"
      >
        {conteudoDaFicha}
      </div>
    );
  }

  return (
    <div className="flex w-full flex-1 flex-col bg-noite text-on-primary">
      <header className="relative flex flex-col items-center gap-space-2 overflow-hidden px-space-5 pb-space-5 pt-space-5 text-center">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-10 left-1/2 h-64 w-64 -translate-x-1/2 rounded-full bg-carmim-800/35 blur-3xl"
        />
        <div className="relative z-10 flex w-full items-center justify-between">
          <Link
            href="/clube"
            aria-label="Voltar para O Clube"
            className="siena-press flex h-11 w-11 items-center justify-center rounded-full border border-on-primary/15 bg-on-primary/10 text-on-primary"
          >
            <Icone nome="chevron_left" className="text-[20px]" />
          </Link>
          <span className="font-title text-title-lg text-on-primary">
            O Clube
          </span>
          <div className="h-11 w-11" aria-hidden="true" />
        </div>

        <div className="relative z-10 flex h-20 w-20 items-center justify-center rounded-full bg-surface-container p-1">
          <Image
            src={escudo}
            alt="Escudo do A.E. Siena Voleibol"
            className="h-full w-full rounded-full object-contain"
          />
        </div>
        <div className="relative z-10 flex flex-col gap-0.5">
          <p className="font-headline text-headline-md text-on-primary">
            A.E. Siena Voleibol
          </p>
          <p className="font-body text-body-sm text-pedra-300">Ficha do membro</p>
        </div>
      </header>

      <main className="siena-sheet-panel relative z-10 flex w-full flex-1 flex-col items-center gap-space-4 rounded-t-xl bg-surface-container px-space-5 pb-space-8 pt-space-3 text-on-surface shadow-sheet">
        <div
          aria-hidden="true"
          className="h-1 w-10 rounded-full bg-outline-variant"
        />
        {conteudoDaFicha}
      </main>
    </div>
  );
}
