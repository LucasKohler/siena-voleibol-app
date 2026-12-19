'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import escudo from '../../../assets/images/escudo_ae_siena.png';
import { Botao } from '@/components/ui/botao';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { AvatarDoMembro } from './avatar-do-membro';
import { FichaDoMembro } from './ficha-do-membro';
import {
  filtrarAtletas,
  posicoesDoElenco,
  type AtletaDoClube,
} from './filtro';

// A18 · O Clube — Membros, conforme screens/a18-o-clube-membros/
// OClubeMembros.html e D3. A página cliente lê a listagem real em
// GET /api/atleta/clube/membros, de mesma origem e sem cache. A API já recorta
// o elenco pela categoria aprovada da sessão e devolve os dados institucionais
// do clube; a interface busca por nome e filtra por posição principal ou
// secundária. A comissão fica em seção própria, sem seletor de outras
// categorias e sem totais fictícios. Tocar num card abre a ficha (A19) em
// BottomSheet sobre o diretório, reutilizando FichaDoMembro; a rota direta
// /clube/membros/[tipo]/[id] continua valendo para links abertos fora do app.

type CategoriaDoClube = {
  id: string;
  name: string;
};

type ComissaoDoClube = {
  id: string;
  name: string;
  function_label: string;
};

type RespostaDaLista = {
  category?: CategoriaDoClube;
  athletes?: AtletaDoClube[];
  staff?: ComissaoDoClube[];
  total_membros_clube?: number;
  cidade?: string;
  ano_fundacao?: number;
};

type DadosInstitucionais = {
  cidade: string | null;
  anoFundacao: number | null;
  totalMembros: number | null;
};

type TipoDeMembro = 'atleta' | 'comissao';

type MembroAberto = {
  tipo: TipoDeMembro;
  id: string;
};

type Tela = 'carregando' | 'lista' | 'restrito' | 'sessao' | 'erro';

const CHAVE_DA_FICHA_NO_HISTORICO = '__sienaFichaDoMembro';
const CHAVE_DO_TIPO_DA_FICHA_NO_HISTORICO = '__sienaFichaTipo';
const CHAVE_DO_ID_DA_FICHA_NO_HISTORICO = '__sienaFichaId';

type FichaNoHistorico = MembroAberto & {
  marcador: string;
};

function estadoAtualDoHistorico(): Record<string, unknown> {
  const estado: unknown = window.history.state;
  return estado !== null && typeof estado === 'object'
    ? (estado as Record<string, unknown>)
    : {};
}

function fichaDaEntradaAtual(): FichaNoHistorico | null {
  const estado = estadoAtualDoHistorico();
  const marcador = estado[CHAVE_DA_FICHA_NO_HISTORICO];
  const tipo = estado[CHAVE_DO_TIPO_DA_FICHA_NO_HISTORICO];
  const id = estado[CHAVE_DO_ID_DA_FICHA_NO_HISTORICO];
  if (
    typeof marcador === 'string' &&
    (tipo === 'atleta' || tipo === 'comissao') &&
    typeof id === 'string' &&
    id !== ''
  ) {
    return { marcador, tipo, id };
  }
  return null;
}

function marcadorDaEntradaAtual(): string | null {
  return fichaDaEntradaAtual()?.marcador ?? null;
}

function classesDoFiltro(ativo: boolean): string {
  return `siena-press shrink-0 min-h-[44px] rounded-full border px-space-4 font-label text-label-lg ${
    ativo
      ? 'border-noite bg-noite text-on-secondary'
      : 'border-outline bg-surface-container text-on-surface'
  }`;
}

function posicoesVisiveis(atleta: AtletaDoClube): string {
  return [atleta.primary_position, atleta.secondary_position]
    .filter(
      (posicao): posicao is string =>
        typeof posicao === 'string' && posicao !== '',
    )
    .join(' · ');
}

function dadosInstitucionais(
  dados: RespostaDaLista,
): DadosInstitucionais {
  return {
    cidade:
      typeof dados.cidade === 'string' && dados.cidade.trim() !== ''
        ? dados.cidade
        : null,
    anoFundacao:
      typeof dados.ano_fundacao === 'number' &&
      Number.isFinite(dados.ano_fundacao) &&
      dados.ano_fundacao > 0
        ? dados.ano_fundacao
        : null,
    totalMembros:
      typeof dados.total_membros_clube === 'number' &&
      Number.isFinite(dados.total_membros_clube) &&
      dados.total_membros_clube >= 0
        ? dados.total_membros_clube
        : null,
  };
}

function linhaInstitucional(dados: DadosInstitucionais): string {
  const partes: string[] = [];
  if (dados.cidade !== null) {
    partes.push(dados.cidade);
  }
  if (dados.anoFundacao !== null) {
    partes.push(`desde ${dados.anoFundacao}`);
  }
  if (dados.totalMembros !== null) {
    partes.push(
      `${dados.totalMembros} ${
        dados.totalMembros === 1 ? 'membro' : 'membros'
      }`,
    );
  }
  return partes.join(' · ');
}

export function PaginaClube() {
  const router = useRouter();
  const [tela, setTela] = useState<Tela>('carregando');
  const [categoria, setCategoria] = useState<CategoriaDoClube | null>(null);
  const [institucional, setInstitucional] = useState<DadosInstitucionais>({
    cidade: null,
    anoFundacao: null,
    totalMembros: null,
  });
  const [atletas, setAtletas] = useState<AtletaDoClube[]>([]);
  const [comissao, setComissao] = useState<ComissaoDoClube[]>([]);
  const [busca, setBusca] = useState('');
  const [posicao, setPosicao] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [membroAberto, setMembroAberto] = useState<MembroAberto | null>(
    null,
  );
  const numeroDaFichaRef = useRef(0);
  const marcadorDaFichaRef = useRef<string | null>(null);

  useEffect(() => {
    function aoMudarHistorico() {
      const ficha = fichaDaEntradaAtual();
      if (ficha !== null) {
        marcadorDaFichaRef.current = ficha.marcador;
        setMembroAberto({ tipo: ficha.tipo, id: ficha.id });
        return;
      }
      marcadorDaFichaRef.current = null;
      setMembroAberto(null);
    }

    window.addEventListener('popstate', aoMudarHistorico);
    return () => {
      window.removeEventListener('popstate', aoMudarHistorico);
    };
  }, []);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        const resposta = await fetch('/api/atleta/clube/membros', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo) {
          return;
        }

        // Sessão recusada: nenhum dado do Clube é renderizado e o atleta
        // volta ao login para autenticar de novo.
        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        // Sessão válida sem o papel de atleta ativo: a tela apresenta o
        // bloqueio sem exibir o diretório.
        if (resposta.status === 403) {
          setTela('restrito');
          return;
        }
        if (!resposta.ok) {
          setTela('erro');
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as
          | RespostaDaLista
          | null;
        if (!ativo) {
          return;
        }
        if (
          dados === null ||
          typeof dados.category?.id !== 'string' ||
          typeof dados.category.name !== 'string' ||
          !Array.isArray(dados.athletes) ||
          !Array.isArray(dados.staff)
        ) {
          setTela('erro');
          return;
        }

        setCategoria(dados.category);
        setInstitucional(dadosInstitucionais(dados));
        setAtletas(dados.athletes);
        setComissao(dados.staff);
        // Uma releitura pode não ter mais a posição escolhida; nesse caso o
        // filtro volta para "Todas" em vez de esconder todo o elenco.
        setPosicao((atual) =>
          atual !== null && posicoesDoElenco(dados.athletes!).includes(atual)
            ? atual
            : null,
        );
        setTela('lista');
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
  }, [tentativa]);

  const posicoes = useMemo(() => posicoesDoElenco(atletas), [atletas]);
  const visiveis = useMemo(
    () => filtrarAtletas(atletas, busca, posicao),
    [atletas, busca, posicao],
  );
  const textoInstitucional = useMemo(
    () => linhaInstitucional(institucional),
    [institucional],
  );

  function tentarNovamente() {
    setTela('carregando');
    setTentativa((valor) => valor + 1);
  }

  function limparFiltros() {
    setBusca('');
    setPosicao(null);
  }

  function abrirMembroNaFolha(
    evento: MouseEvent<HTMLAnchorElement>,
    tipo: TipoDeMembro,
    id: string,
  ) {
    if (
      evento.metaKey ||
      evento.ctrlKey ||
      evento.shiftKey ||
      evento.altKey ||
      evento.button !== 0
    ) {
      return;
    }
    evento.preventDefault();
    numeroDaFichaRef.current += 1;
    const marcador = `ficha-${numeroDaFichaRef.current}`;
    window.history.pushState(
      {
        ...estadoAtualDoHistorico(),
        [CHAVE_DA_FICHA_NO_HISTORICO]: marcador,
        [CHAVE_DO_TIPO_DA_FICHA_NO_HISTORICO]: tipo,
        [CHAVE_DO_ID_DA_FICHA_NO_HISTORICO]: id,
      },
      '',
      window.location.href,
    );
    marcadorDaFichaRef.current = marcador;
    setMembroAberto({ tipo, id });
  }

  function fecharMembro() {
    const marcadorAtivo = marcadorDaFichaRef.current;
    if (
      marcadorAtivo !== null &&
      marcadorDaEntradaAtual() === marcadorAtivo
    ) {
      window.history.back();
    }
    marcadorDaFichaRef.current = null;
    setMembroAberto(null);
  }

  return (
    <div className="flex w-full flex-1 flex-col">
      <header className="relative flex flex-col items-center gap-space-3 overflow-hidden bg-noite px-space-5 pb-space-6 pt-space-5 text-center text-on-primary">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-10 left-1/2 h-64 w-64 -translate-x-1/2 rounded-full bg-carmim-800/35 blur-3xl"
        />
        <div className="relative z-10 flex w-full items-center justify-between">
          <Link
            href="/inicio"
            aria-label="Voltar para Início"
            className="siena-press flex h-11 w-11 items-center justify-center rounded-full border border-on-primary/15 bg-on-primary/10 text-on-primary"
          >
            <Icone nome="chevron_left" className="text-[20px]" />
          </Link>
          <span className="font-title text-title-lg text-on-primary">
            O Clube
          </span>
          <div className="h-11 w-11" aria-hidden="true" />
        </div>

        <div className="relative z-10 flex h-24 w-24 items-center justify-center rounded-full bg-surface-container p-1">
          <Image
            src={escudo}
            alt="Escudo do A.E. Siena Voleibol"
            className="h-full w-full rounded-full object-contain"
          />
        </div>

        <div className="relative z-10 flex flex-col gap-0.5">
          <h1 className="font-headline text-headline-md text-on-primary">
            A.E. Siena Voleibol
          </h1>
          {textoInstitucional !== '' && (
            <p className="font-body text-body-sm text-pedra-300 tabular-nums">
              {textoInstitucional}
            </p>
          )}
          {categoria !== null ? (
            <p className="font-body text-body-sm text-pedra-300">
              Categoria atual ·{' '}
              <strong className="font-semibold text-on-primary">
                {categoria.name}
              </strong>
            </p>
          ) : (
            <p className="font-body text-body-sm text-pedra-300">
              Categoria da sua ficha
            </p>
          )}
        </div>
      </header>

      <main className="flex min-w-0 flex-1 flex-col gap-space-4 px-space-5 pb-space-5 pt-space-4">
        {tela === 'carregando' && (
          <p
            role="status"
            className="font-body text-body-lg text-on-surface-variant"
          >
            Carregando os membros do Clube…
          </p>
        )}

        {tela === 'erro' && (
          <Card className="flex flex-col gap-space-3">
            <div className="flex items-center gap-space-2 text-on-surface">
              <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
              <h2 className="font-title text-title-lg">
                Não foi possível carregar O Clube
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
              onClick={tentarNovamente}
              className="rounded"
            >
              Tentar novamente
            </Botao>
          </Card>
        )}

        {tela === 'sessao' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Sua sessão expirou
            </h2>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Entre novamente para ver o elenco do clube.
            </p>
            <Link
              href="/login"
              className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
            >
              Entrar
            </Link>
          </Card>
        )}

        {tela === 'restrito' && (
          <Card className="flex flex-col gap-space-3">
            <div className="flex items-center gap-space-2 text-on-surface">
              <Icone nome="lock" className="text-[22px] text-carmim-600" />
              <h2 className="font-title text-title-lg">
                Acesso restrito ao Clube
              </h2>
            </div>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Esta área é reservada aos atletas ativos do clube.
            </p>
            <Link
              href="/"
              className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
            >
              Voltar à entrada
            </Link>
          </Card>
        )}

        {tela === 'lista' && (
          <>
            {atletas.length > 0 && (
              <section
                aria-label="Buscar e filtrar atletas"
                className="flex flex-col gap-space-2"
              >
                <label
                  htmlFor="busca-atleta"
                  className="font-label text-label-lg text-on-surface"
                >
                  Buscar atleta
                </label>
                <div className="relative">
                  <Icone
                    nome="search"
                    className="pointer-events-none absolute left-space-3 top-1/2 -translate-y-1/2 text-[20px] text-on-surface-variant"
                  />
                  <input
                    id="busca-atleta"
                    type="search"
                    value={busca}
                    onChange={(evento) => setBusca(evento.target.value)}
                    placeholder="Nome do atleta"
                    autoComplete="off"
                    className="min-h-[44px] w-full rounded border border-outline bg-surface-container pl-10 pr-space-3 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none"
                  />
                </div>

                {posicoes.length > 0 && (
                  <div
                    role="group"
                    aria-label="Filtrar por posição"
                    className="no-scrollbar flex items-center gap-space-2 overflow-x-auto pb-1"
                  >
                    <button
                      type="button"
                      aria-pressed={posicao === null}
                      onClick={() => setPosicao(null)}
                      className={classesDoFiltro(posicao === null)}
                    >
                      Todas
                    </button>
                    {posicoes.map((nomeDaPosicao) => (
                      <button
                        key={nomeDaPosicao}
                        type="button"
                        aria-pressed={posicao === nomeDaPosicao}
                        onClick={() => setPosicao(nomeDaPosicao)}
                        className={classesDoFiltro(
                          posicao === nomeDaPosicao,
                        )}
                      >
                        {nomeDaPosicao}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}

            <section
              aria-labelledby="titulo-comissao"
              className="flex flex-col gap-space-2"
            >
              <h2
                id="titulo-comissao"
                className="font-label text-label-lg text-on-surface-variant"
              >
                Comissão técnica
              </h2>
              {comissao.length === 0 ? (
                <Card className="text-center">
                  <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                    Comissão técnica ainda não cadastrada nesta categoria.
                  </p>
                </Card>
              ) : (
                <ul className="flex flex-col gap-space-2">
                  {comissao.map((membro) => (
                    <li key={membro.id}>
                      <Link
                        href={`/clube/membros/comissao/${membro.id}`}
                        onClick={(evento) =>
                          abrirMembroNaFolha(
                            evento,
                            'comissao',
                            membro.id,
                          )
                        }
                        className="siena-press flex min-h-[64px] items-center gap-space-3 rounded-lg border border-outline bg-surface-container p-space-3 text-on-surface"
                      >
                        <AvatarDoMembro nome={membro.name} />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="break-words whitespace-normal font-title text-title-lg">
                            {membro.name}
                          </span>
                          <span className="break-words whitespace-normal font-body text-body-sm text-on-surface-variant">
                            {membro.function_label}
                          </span>
                        </span>
                        <Icone
                          nome="chevron_right"
                          className="shrink-0 text-[20px] text-on-surface-variant"
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section
              aria-labelledby="titulo-atletas"
              className="flex flex-col gap-space-2"
            >
              <div className="flex items-baseline justify-between gap-space-2">
                <h2
                  id="titulo-atletas"
                  className="font-label text-label-lg text-on-surface-variant"
                >
                  Atletas
                </h2>
                {atletas.length > 0 && (
                  <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                    {visiveis.length} de {atletas.length}
                  </span>
                )}
              </div>

              {atletas.length === 0 ? (
                <Card className="text-center">
                  <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                    Nenhum atleta ativo nesta categoria.
                  </p>
                </Card>
              ) : visiveis.length === 0 ? (
                <Card className="flex flex-col items-center gap-space-3 text-center">
                  <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low">
                    <Icone
                      nome="search_off"
                      className="text-[26px] text-on-surface-variant"
                    />
                  </div>
                  <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                    Nenhum atleta encontrado para esta busca.
                  </p>
                  <Botao
                    variante="secundario"
                    type="button"
                    onClick={limparFiltros}
                    className="rounded"
                  >
                    Limpar busca e filtro
                  </Botao>
                </Card>
              ) : (
                <div className="grid grid-cols-3 gap-space-3">
                  {visiveis.map((atleta) => (
                    <Link
                      key={atleta.id}
                      href={`/clube/membros/atleta/${atleta.id}`}
                      onClick={(evento) =>
                        abrirMembroNaFolha(evento, 'atleta', atleta.id)
                      }
                      className="siena-press flex min-w-0 flex-col items-center gap-space-2 rounded-lg border border-outline bg-surface-container p-space-3 text-center"
                    >
                      <AvatarDoMembro
                        nome={atleta.name}
                        className="h-14 w-14 font-headline text-title-lg"
                      />
                      <span className="flex w-full min-w-0 flex-col">
                        <span className="w-full break-words whitespace-normal font-label text-label-lg text-on-surface">
                          {atleta.name}
                        </span>
                        <span className="w-full break-words whitespace-normal font-body text-body-sm text-on-surface-variant">
                          {posicoesVisiveis(atleta)}
                        </span>
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </main>

      <BottomSheet
        aberto={membroAberto !== null}
        titulo="Ficha do membro"
        aoFechar={fecharMembro}
      >
        {membroAberto !== null && (
          <FichaDoMembro
            key={`${membroAberto.tipo}/${membroAberto.id}`}
            tipo={membroAberto.tipo}
            id={membroAberto.id}
            emFolha
            aoVoltar={fecharMembro}
          />
        )}
      </BottomSheet>
    </div>
  );
}
