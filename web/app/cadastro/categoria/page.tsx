'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Botao } from '@/components/ui/botao';
import { Icone } from '@/components/ui/icone';

// A05 · Qual é a sua categoria?, conforme
// screens/a05-cadastro-categoria/CadastroCategoria.html e D1/D7. O catálogo
// vem de GET /api/cadastro/categorias; os cartões de nível e o controle
// segmentado de naipe escolhem o id real do banco. A confirmação cria a conta
// pendente e segue para A06. A mesma tela atende /cadastro/categoria?editar=1
// no modo de correção do atleta pendente (ver arquivo 10.2): lê o resumo de
// A06, preseleciona a categoria vigente e envia por PUT, sem pedir as
// credenciais de A03 e sem criar outra pendência.

type Categoria = {
  id: string;
  name: string;
  gender: 'male' | 'female';
  level: 'competition' | 'base';
  sort_order: number;
};

type Rascunho = {
  stage?: string;
};

type ResumoDaAnalise = {
  category_id?: string;
  status?: string;
};

type RespostaDeErro = {
  error?: {
    code?: string;
    message?: string;
  };
};

const ETAPAS_VALIDAS = new Set(['acesso', 'dados', 'categoria', 'concluido']);

function TelaCarregando() {
  return (
    <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex items-center justify-center bg-surface">
      <p role="status" className="font-body text-body-lg text-on-surface-variant">
        Carregando as categorias…
      </p>
    </main>
  );
}

export default function PaginaCadastroCategoria() {
  // useSearchParams exige a fronteira de Suspense na renderização estática.
  return (
    <Suspense fallback={<TelaCarregando />}>
      <TelaCadastroCategoria />
    </Suspense>
  );
}

function TelaCadastroCategoria() {
  const router = useRouter();
  const parametros = useSearchParams();
  const modoEdicao = parametros.get('editar') === '1';

  const [carregando, setCarregando] = useState(true);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [etapa, setEtapa] = useState('categoria');
  const [nivel, setNivel] = useState<'competition' | 'base'>('competition');
  const [naipe, setNaipe] = useState<'male' | 'female'>('male');
  const [erro, setErro] = useState<string | null>(null);
  const [conflito, setConflito] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        if (modoEdicao) {
          // Correção de A06: a fonte da categoria vigente é o resumo da
          // própria conta. O rascunho de A03–A05 já foi consumido na
          // confirmação e não é necessário aqui.
          const [respostaCategorias, respostaResumo] = await Promise.all([
            fetch('/api/cadastro/categorias', {
              cache: 'no-store',
              credentials: 'same-origin',
            }),
            fetch('/api/cadastro/em-analise', {
              cache: 'no-store',
              credentials: 'same-origin',
            }),
          ]);
          if (!ativo) {
            return;
          }

          if (
            respostaResumo.status === 401 ||
            respostaCategorias.status === 401
          ) {
            setEtapa('sessao');
            setCarregando(false);
            router.replace('/login');
            return;
          }
          // A correção só pertence ao atleta titular. Um 403 não expõe a
          // ficha nem oferece retorno a A06: apresenta o retorno seguro a /
          // e a saída da conta, como o bloco de acesso de A06.
          if (
            respostaResumo.status === 403 ||
            respostaCategorias.status === 403
          ) {
            setEtapa('restrito');
            setCarregando(false);
            return;
          }
          if (!respostaCategorias.ok || !respostaResumo.ok) {
            setEtapa('erro');
            setCarregando(false);
            return;
          }

          const catalogo = (await respostaCategorias.json().catch(() => null)) as
            | { categories?: Categoria[] }
            | null;
          const resumo = (await respostaResumo.json().catch(() => null)) as
            | ResumoDaAnalise
            | null;
          if (!ativo) {
            return;
          }

          const lista = Array.isArray(catalogo?.categories)
            ? catalogo.categories
            : [];
          if (
            lista.length === 0 ||
            resumo === null ||
            typeof resumo.category_id !== 'string'
          ) {
            setEtapa('erro');
            setCarregando(false);
            return;
          }
          if (resumo.status === 'active') {
            // A análise terminou com aprovação: A05 não reabre a decisão e o
            // atleta segue para a área funcional.
            setEtapa('sessao');
            setCarregando(false);
            router.replace('/inicio');
            return;
          }
          if (resumo.status !== 'pending_approval') {
            setEtapa('sessao');
            setCarregando(false);
            router.replace('/login');
            return;
          }

          const atual = lista.find(
            (categoria) => categoria.id === resumo.category_id,
          );
          if (atual) {
            setNivel(atual.level);
            setNaipe(atual.gender);
          }
          setCategorias(lista);
          setEtapa('categoria');
          setCarregando(false);
          return;
        }

        const [respostaCategorias, respostaRascunho] = await Promise.all([
          fetch('/api/cadastro/categorias', {
            cache: 'no-store',
            credentials: 'same-origin',
          }),
          fetch('/api/cadastro/rascunho', {
            cache: 'no-store',
            credentials: 'same-origin',
          }),
        ]);
        if (
          respostaCategorias.status === 401 ||
          respostaRascunho.status === 401
        ) {
          if (ativo) {
            setEtapa('sessao');
            setCarregando(false);
            router.replace('/login');
          }
          return;
        }
        if (!respostaCategorias.ok || !respostaRascunho.ok) {
          if (ativo) {
            setEtapa('erro');
            setCarregando(false);
          }
          return;
        }

        const catalogo = (await respostaCategorias.json().catch(() => null)) as
          | { categories?: Categoria[] }
          | null;
        const rascunho = (await respostaRascunho.json().catch(() => null)) as
          | Rascunho
          | null;
        if (!ativo) {
          return;
        }

        const lista = Array.isArray(catalogo?.categories)
          ? catalogo.categories
          : [];
        if (
          lista.length === 0 ||
          typeof rascunho?.stage !== 'string' ||
          !ETAPAS_VALIDAS.has(rascunho.stage)
        ) {
          setEtapa('erro');
          setCarregando(false);
          return;
        }

        setCategorias(lista);
        if (rascunho.stage === 'concluido') {
          // A etapa já foi confirmada: A05 não reabre o envio nem cria outra
          // pendência. O atleta segue para o resumo de A06.
          setEtapa('concluido');
          setCarregando(false);
          router.replace('/cadastro/em-analise');
          return;
        }
        setEtapa(rascunho.stage);
        setCarregando(false);
      } catch {
        if (ativo) {
          setEtapa('erro');
          setCarregando(false);
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // A releitura só acontece pelo botão "Tentar novamente"; o router não entra
    // nas dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa, modoEdicao]);

  function tentarNovamente() {
    setEtapa('categoria');
    setErro(null);
    setConflito(false);
    setCategorias([]);
    setCarregando(true);
    setTentativa((valor) => valor + 1);
  }

  const selecionada = categorias.find(
    (categoria) => categoria.level === nivel && categoria.gender === naipe,
  );

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando) {
      return;
    }
    setErro(null);
    setConflito(false);

    if (!selecionada) {
      setErro('Escolha o nível e o naipe da sua categoria.');
      return;
    }

    setEnviando(true);
    try {
      const resposta = await fetch('/api/cadastro/categoria', {
        method: modoEdicao ? 'PUT' : 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category_id: selecionada.id }),
      });

      if (resposta.ok) {
        router.push('/cadastro/em-analise');
        return;
      }

      const corpo = (await resposta.json().catch(() => null)) as
        | RespostaDeErro
        | null;
      const codigo = corpo?.error?.code;

      if (modoEdicao) {
        if (resposta.status === 401) {
          setEtapa('sessao');
          router.replace('/login');
          return;
        }
        if (resposta.status === 403) {
          // A sessão perdeu o direito de corrigir esta ficha: encerra o
          // formulário sem oferecer A06 e deixa a saída segura em /.
          setEtapa('restrito');
          return;
        }
        if (resposta.status === 409 && codigo === 'review_closed') {
          // A decisão administrativa já encerrou a análise: A05 não
          // sobrescreve a ficha e A06 apresenta o estado resultante.
          setErro(
            'A análise do cadastro já foi decidida pela administração. Veja o estado atual em A06.',
          );
          router.push('/cadastro/em-analise');
          return;
        }
        if (resposta.status === 422 && codigo === 'invalid_category') {
          setErro('A categoria escolhida não está no catálogo do clube.');
          return;
        }
        setErro('Não foi possível salvar a categoria agora. Tente novamente.');
        return;
      }

      if (resposta.status === 422 && codigo === 'invalid_category') {
        setErro('A categoria escolhida não está no catálogo do clube.');
        return;
      }
      if (resposta.status === 409 && codigo === 'identifier_in_use') {
        setConflito(true);
        setErro(
          'Este e-mail, telefone ou conta Google já está em uso. Entre na conta existente ou corrija o acesso.',
        );
        return;
      }
      if (resposta.status === 409 && codigo === 'incomplete_step') {
        setErro(
          'Conclua o acesso e os dados do atleta antes de enviar a categoria.',
        );
        return;
      }
      setErro('Não foi possível enviar a categoria agora. Tente novamente.');
    } catch {
      setErro(
        modoEdicao
          ? 'Não foi possível salvar a categoria agora. Tente novamente.'
          : 'Não foi possível enviar a categoria agora. Tente novamente.',
      );
    } finally {
      setEnviando(false);
    }
  }

  if (carregando) {
    return <TelaCarregando />;
  }

  if (etapa === 'concluido') {
    return <TelaCarregando />;
  }

  if (etapa === 'restrito') {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-8 flex flex-col items-center justify-center gap-space-4 bg-surface text-center">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Área do atleta em análise
        </h1>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Esta correção só pode ser feita pelo atleta titular da solicitação. A
          sua sessão pertence a outro papel, então não há categoria para
          corrigir aqui.
        </p>
        <Link
          href="/"
          className="siena-press min-h-[52px] w-full rounded-md bg-carmim-600 hover:bg-carmim-800 text-on-primary flex items-center justify-center gap-space-2 px-space-5 font-label text-label-lg"
        >
          Voltar à entrada
        </Link>
        <BotaoSair className="w-full rounded" />
      </main>
    );
  }

  if (etapa === 'sessao') {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-8 flex flex-col items-center justify-center gap-space-4 bg-surface text-center">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Sua sessão expirou
        </h1>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Entre novamente para acompanhar a análise do seu cadastro.
        </p>
        <Link
          href="/login"
          className="siena-press min-h-[52px] w-full rounded-md bg-carmim-600 hover:bg-carmim-800 text-on-primary flex items-center justify-center gap-space-2 px-space-5 font-label text-label-lg"
        >
          Entrar
        </Link>
      </main>
    );
  }

  if (etapa === 'erro') {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col gap-space-5 bg-surface">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Qual é a sua categoria?
        </h1>
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          Não foi possível carregar o cadastro agora.
        </p>
        <Botao
          variante="secundario"
          type="button"
          onClick={tentarNovamente}
          className="w-full rounded"
        >
          Tentar novamente
        </Botao>
        <Link
          href={modoEdicao ? '/cadastro/em-analise' : '/cadastro/dados'}
          className="siena-press min-h-[52px] w-full rounded-md border border-outline bg-surface-container text-carmim-600 flex items-center justify-center gap-space-2 px-space-5 font-label text-label-lg"
        >
          {modoEdicao ? 'Voltar à análise' : 'Voltar aos dados'}
        </Link>
      </main>
    );
  }

  const etapaIncompleta = etapa === 'acesso' || etapa === 'dados';
  const destinoDeVolta = modoEdicao ? '/cadastro/em-analise' : '/cadastro/dados';

  return (
    <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col justify-between gap-space-5 bg-surface siena-fade-slide">
      <div className="flex flex-col gap-space-5">
        <header className="flex flex-col gap-space-4">
          <Link
            href={destinoDeVolta}
            aria-label={modoEdicao ? 'Voltar à análise' : 'Voltar'}
            className="siena-press w-11 h-11 rounded-full bg-surface-container border border-outline flex items-center justify-center text-on-surface"
          >
            <Icone nome="chevron_left" className="text-[20px]" />
          </Link>
          <div className="flex flex-col gap-space-2">
            {modoEdicao ? (
              <span className="font-label text-label-sm uppercase text-carmim-600 tracking-widest">
                Correção da categoria
              </span>
            ) : (
              <>
                <div className="grid grid-cols-4 gap-space-2" aria-hidden="true">
                  <div className="h-1 rounded-full bg-carmim-600" />
                  <div className="h-1 rounded-full bg-carmim-600" />
                  <div className="h-1 rounded-full bg-carmim-600" />
                  <div className="h-1 rounded-full bg-outline-variant" />
                </div>
                <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                  Etapa 3 de 4
                </span>
              </>
            )}
          </div>
        </header>

        <div className="flex flex-col gap-space-1">
          <h1 className="font-headline text-headline-lg text-on-surface">
            Qual é a sua categoria?
          </h1>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            {modoEdicao
              ? 'Corrija a categoria da sua solicitação. A análise continua com o clube e a fila mantém a mesma solicitação.'
              : 'O app se adapta a ela: treinos, convocações, cobranças e agenda mostram só o que é seu.'}
          </p>
        </div>

        {etapaIncompleta ? (
          <div className="flex flex-col gap-space-2">
            <p
              role="alert"
              className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              Conclua a etapa de acesso e os dados do atleta antes da categoria.
            </p>
            <Link
              href={etapa === 'acesso' ? '/cadastro/acesso' : '/cadastro/dados'}
              className="siena-press min-h-[44px] w-full rounded-md inline-flex items-center justify-center font-label text-label-lg text-carmim-600"
            >
              {etapa === 'acesso' ? 'Voltar ao acesso' : 'Voltar aos dados'}
            </Link>
          </div>
        ) : null}

        <form className="flex flex-col gap-space-5" onSubmit={aoEnviar} noValidate>
          <fieldset className="flex flex-col gap-space-3">
            <legend className="font-label text-label-lg text-on-surface">
              Nível
            </legend>
            <button
              type="button"
              aria-label="Competição"
              aria-describedby="descricao-nivel-competicao"
              aria-pressed={nivel === 'competition'}
              onClick={() => setNivel('competition')}
              className={`siena-press min-h-[44px] text-left p-space-4 rounded-lg border-2 flex items-start gap-space-3 transition-colors ${
                nivel === 'competition'
                  ? 'bg-carmim-100 border-carmim-600'
                  : 'bg-surface-container border-outline'
              }`}
            >
              <span
                className={`w-11 h-11 rounded-sm flex items-center justify-center shrink-0 ${
                  nivel === 'competition'
                    ? 'bg-carmim-600 text-on-primary'
                    : 'bg-surface-container-low text-on-surface'
                }`}
                aria-hidden="true"
              >
                <Icone nome="emoji_events" className="text-[22px]" />
              </span>
              <span className="flex-1 flex flex-col gap-space-1">
                <span className="font-title text-title-lg text-on-surface">
                  Competição
                </span>
                <span
                  id="descricao-nivel-competicao"
                  className="font-body text-body-sm text-on-surface-variant"
                >
                  Disputa a Liga e etapas oficiais. Recebe convocações.
                </span>
              </span>
              <Icone
                nome={
                  nivel === 'competition'
                    ? 'check_circle'
                    : 'radio_button_unchecked'
                }
                className={`text-[24px] shrink-0 ${
                  nivel === 'competition'
                    ? 'text-carmim-600'
                    : 'text-outline-variant'
                }`}
              />
            </button>

            <button
              type="button"
              aria-label="Base"
              aria-describedby="descricao-nivel-base"
              aria-pressed={nivel === 'base'}
              onClick={() => setNivel('base')}
              className={`siena-press min-h-[44px] text-left p-space-4 rounded-lg border-2 flex items-start gap-space-3 transition-colors ${
                nivel === 'base'
                  ? 'bg-carmim-100 border-carmim-600'
                  : 'bg-surface-container border-outline'
              }`}
            >
              <span
                className={`w-11 h-11 rounded-sm flex items-center justify-center shrink-0 ${
                  nivel === 'base'
                    ? 'bg-carmim-600 text-on-primary'
                    : 'bg-surface-container-low text-on-surface'
                }`}
                aria-hidden="true"
              >
                <Icone nome="sports_volleyball" className="text-[22px]" />
              </span>
              <span className="flex-1 flex flex-col gap-space-1">
                <span className="font-title text-title-lg text-on-surface">
                  Base
                </span>
                <span
                  id="descricao-nivel-base"
                  className="font-body text-body-sm text-on-surface-variant"
                >
                  Formação e desenvolvimento. Treinos e festivais.
                </span>
              </span>
              <Icone
                nome={nivel === 'base' ? 'check_circle' : 'radio_button_unchecked'}
                className={`text-[24px] shrink-0 ${
                  nivel === 'base' ? 'text-carmim-600' : 'text-outline-variant'
                }`}
              />
            </button>
          </fieldset>

          <fieldset className="flex min-w-0 flex-col gap-space-2 border-0 p-0 m-0">
            <legend className="font-label text-label-lg text-on-surface">
              Naipe
            </legend>
            <div className="relative grid grid-cols-2 p-1 rounded-full bg-surface-container-low border border-outline">
              <div
                aria-hidden="true"
                className={`siena-pill-thumb absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-full bg-surface-container border border-outline ${
                  naipe === 'male' ? 'translate-x-full' : ''
                }`}
              />
              <button
                type="button"
                aria-label="Feminino"
                aria-pressed={naipe === 'female'}
                onClick={() => setNaipe('female')}
                className={`relative z-10 min-h-[44px] rounded-full font-label text-label-lg transition-colors ${
                  naipe === 'female' ? 'text-on-surface' : 'text-on-surface-variant'
                }`}
              >
                Feminino
              </button>
              <button
                type="button"
                aria-label="Masculino"
                aria-pressed={naipe === 'male'}
                onClick={() => setNaipe('male')}
                className={`relative z-10 min-h-[44px] rounded-full font-label text-label-lg transition-colors ${
                  naipe === 'male' ? 'text-on-surface' : 'text-on-surface-variant'
                }`}
              >
                Masculino
              </button>
            </div>
          </fieldset>

          {selecionada ? (
            <p className="rounded-md border border-outline bg-surface-container px-space-3 py-space-2 font-body text-body-sm text-on-surface-variant">
              Categoria selecionada: {selecionada.name}
            </p>
          ) : null}

          {erro ? (
            <div className="flex flex-col gap-space-2">
              <p
                role="alert"
                className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
              >
                {erro}
              </p>
              <div className="flex flex-col gap-space-2">
                {modoEdicao ? (
                  <Link
                    href="/cadastro/em-analise"
                    className="siena-press min-h-[44px] w-full rounded-md inline-flex items-center justify-center font-label text-label-lg text-carmim-600"
                  >
                    Voltar à análise
                  </Link>
                ) : (
                  <>
                    {conflito ? (
                      <Link
                        href="/login"
                        className="siena-press min-h-[44px] w-full rounded-md inline-flex items-center justify-center font-label text-label-lg text-carmim-600"
                      >
                        Entrar
                      </Link>
                    ) : null}
                    <Link
                      href="/cadastro/acesso"
                      className="siena-press min-h-[44px] w-full rounded-md inline-flex items-center justify-center font-label text-label-lg text-carmim-600"
                    >
                      Corrigir acesso
                    </Link>
                    {conflito ? null : (
                      <Link
                        href="/cadastro/dados"
                        className="siena-press min-h-[44px] w-full rounded-md inline-flex items-center justify-center font-label text-label-lg text-carmim-600"
                      >
                        Corrigir dados
                      </Link>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : null}

          <Botao
            variante="primario"
            type="submit"
            icone={modoEdicao ? 'check' : 'send'}
            carregando={enviando}
            disabled={!selecionada}
            className="w-full min-h-[52px] rounded"
          >
            {modoEdicao ? 'Salvar correção' : 'Enviar para aprovação'}
          </Botao>
        </form>
      </div>
    </main>
  );
}
