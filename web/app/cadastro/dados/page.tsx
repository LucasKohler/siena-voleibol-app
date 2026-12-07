'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Botao } from '@/components/ui/botao';
import { Icone } from '@/components/ui/icone';

// A04 · Conte quem é você, conforme screens/a04-cadastro-dados/CadastroDados.html
// e D1/D7. A tela lê GET /api/cadastro/rascunho, prefere o nome já conhecido do
// Google e envia nome, nascimento, posições e número da camisa para A05. Nunca
// pede senha: quando o rascunho começou em A03, a senha já ficou como hash.

type Rascunho = {
  stage?: string;
  name?: string;
  birth_date?: string;
  primary_position?: string;
  secondary_position?: string;
  jersey_number?: number | null;
};

type RespostaDeErro = {
  error?: {
    code?: string;
    message?: string;
  };
};

const POSICOES = ['Levantador', 'Ponteiro', 'Oposto', 'Central', 'Líbero'];

const ETAPAS_VALIDAS = new Set(['acesso', 'dados', 'categoria', 'concluido']);

export default function PaginaCadastroDados() {
  const router = useRouter();
  const [carregando, setCarregando] = useState(true);
  const [etapa, setEtapa] = useState('dados');
  const [nome, setNome] = useState('');
  const [nascimento, setNascimento] = useState('');
  const [posicaoPrincipal, setPosicaoPrincipal] = useState('');
  const [posicaoSecundaria, setPosicaoSecundaria] = useState('');
  const [numeroDaCamisa, setNumeroDaCamisa] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let ativo = true;

    async function carregarRascunho() {
      try {
        const resposta = await fetch('/api/cadastro/rascunho', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!resposta.ok) {
          if (ativo) {
            setEtapa('erro');
            setCarregando(false);
          }
          return;
        }
        const dados = (await resposta.json().catch(() => null)) as
          | Rascunho
          | null;
        if (!ativo) {
          return;
        }
        if (typeof dados?.stage !== 'string' || !ETAPAS_VALIDAS.has(dados.stage)) {
          setEtapa('erro');
          setCarregando(false);
          return;
        }
        setEtapa(dados.stage);
        if (typeof dados.name === 'string') {
          setNome(dados.name);
        }
        if (typeof dados.birth_date === 'string') {
          setNascimento(dados.birth_date);
        }
        if (typeof dados.primary_position === 'string') {
          setPosicaoPrincipal(dados.primary_position);
        }
        if (typeof dados.secondary_position === 'string') {
          setPosicaoSecundaria(dados.secondary_position);
        }
        if (typeof dados.jersey_number === 'number') {
          setNumeroDaCamisa(String(dados.jersey_number));
        }
        setCarregando(false);
      } catch {
        if (ativo) {
          setEtapa('erro');
          setCarregando(false);
        }
      }
    }

    void carregarRascunho();
    return () => {
      ativo = false;
    };
  }, [tentativa]);

  function tentarNovamente() {
    setEtapa('dados');
    setErro(null);
    setCarregando(true);
    setTentativa((valor) => valor + 1);
  }

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando) {
      return;
    }

    setErro(null);
    if (nome.trim() === '' || nascimento === '' || posicaoPrincipal === '') {
      setErro('Preencha nome, data de nascimento e posição principal.');
      return;
    }

    const numero = numeroDaCamisa.trim();
    const dados = {
      name: nome.trim(),
      birth_date: nascimento,
      primary_position: posicaoPrincipal,
      ...(posicaoSecundaria !== ''
        ? { secondary_position: posicaoSecundaria }
        : {}),
      ...(numero !== '' ? { jersey_number: Number(numero) } : {}),
    };

    setEnviando(true);
    try {
      const resposta = await fetch('/api/cadastro/dados', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(dados),
      });

      if (resposta.ok) {
        router.push('/cadastro/categoria');
        return;
      }

      const corpo = (await resposta.json().catch(() => null)) as
        | RespostaDeErro
        | null;
      if (resposta.status === 409 && corpo?.error?.code === 'incomplete_step') {
        setErro(
          'Conclua a etapa de acesso antes de enviar os dados. Volte ao início do cadastro.',
        );
        return;
      }
      if (resposta.status === 422) {
        setErro('Confira os dados informados do atleta.');
        return;
      }
      setErro('Não foi possível salvar os dados agora. Tente novamente.');
    } catch {
      setErro('Não foi possível salvar os dados agora. Tente novamente.');
    } finally {
      setEnviando(false);
    }
  }

  if (carregando) {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex items-center justify-center bg-surface">
        <p role="status" className="font-body text-body-lg text-on-surface-variant">
          Carregando o cadastro…
        </p>
      </main>
    );
  }

  if (etapa === 'acesso') {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col gap-space-5 bg-surface">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Conte quem é você
        </h1>
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          Comece a etapa de acesso para continuar o cadastro.
        </p>
        <Link
          href="/cadastro/acesso"
          className="siena-press min-h-[44px] inline-flex items-center font-label text-label-lg text-carmim-600"
        >
          Voltar ao acesso
        </Link>
      </main>
    );
  }

  if (etapa === 'concluido') {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col gap-space-5 bg-surface">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Conte quem é você
        </h1>
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          Seu cadastro já foi enviado para análise.
        </p>
        <Link
          href="/cadastro/em-analise"
          className="siena-press min-h-[44px] inline-flex items-center font-label text-label-lg text-carmim-600"
        >
          Ir para a análise
        </Link>
      </main>
    );
  }

  if (etapa === 'erro') {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col gap-space-5 bg-surface">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Conte quem é você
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
          href="/cadastro/acesso"
          className="siena-press min-h-[44px] inline-flex items-center font-label text-label-lg text-carmim-600"
        >
          Voltar ao acesso
        </Link>
      </main>
    );
  }

  return (
    <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col justify-between gap-space-5 bg-surface">
      <div className="flex flex-col gap-space-5">
        <header className="flex flex-col gap-space-4">
          <Link
            href="/cadastro/acesso"
            aria-label="Voltar"
            className="siena-press w-11 h-11 rounded-full bg-surface-container border border-outline flex items-center justify-center text-on-surface"
          >
            <Icone nome="chevron_left" className="text-[20px]" />
          </Link>
          <div className="flex flex-col gap-space-2">
            <div className="grid grid-cols-4 gap-space-2" aria-hidden="true">
              <div className="h-1 rounded-full bg-carmim-600" />
              <div className="h-1 rounded-full bg-carmim-600" />
              <div className="h-1 rounded-full bg-outline-variant" />
              <div className="h-1 rounded-full bg-outline-variant" />
            </div>
            <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
              Etapa 2 de 4
            </span>
          </div>
        </header>

        <div className="flex flex-col gap-space-1">
          <h1 className="font-headline text-headline-lg text-on-surface">
            Conte quem é você
          </h1>
          <p className="font-body text-body-lg text-on-surface-variant">
            Esses dados aparecem no quadro do clube.
          </p>
        </div>

        <form className="flex flex-col gap-space-4" onSubmit={aoEnviar} noValidate>
          <div className="flex flex-col gap-space-2">
            <label htmlFor="nome" className="font-label text-label-lg text-on-surface">
              Nome completo
            </label>
            <input
              id="nome"
              name="name"
              type="text"
              autoComplete="name"
              value={nome}
              onChange={(evento) => setNome(evento.target.value)}
              className="min-h-[52px] px-space-4 rounded bg-surface-container border border-outline font-body text-body-lg font-semibold text-on-surface focus:border-carmim-600 focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-space-2">
            <label
              htmlFor="nascimento"
              className="font-label text-label-lg text-on-surface"
            >
              Data de nascimento
            </label>
            <input
              id="nascimento"
              name="birth_date"
              type="date"
              value={nascimento}
              onChange={(evento) => setNascimento(evento.target.value)}
              className="min-h-[52px] px-space-4 rounded bg-surface-container border border-outline font-body text-body-lg font-semibold text-on-surface focus:border-carmim-600 focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-space-2">
            <label
              htmlFor="posicao-principal"
              className="font-label text-label-lg text-on-surface"
            >
              Posição principal
            </label>
            <select
              id="posicao-principal"
              name="primary_position"
              value={posicaoPrincipal}
              onChange={(evento) => setPosicaoPrincipal(evento.target.value)}
              className="min-h-[52px] px-space-4 rounded bg-surface-container border border-outline font-body text-body-lg font-semibold text-on-surface focus:border-carmim-600 focus:outline-none"
            >
              <option value="">Escolha uma posição</option>
              {POSICOES.map((posicao) => (
                <option key={posicao} value={posicao}>
                  {posicao}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-space-2">
            <label
              htmlFor="posicao-secundaria"
              className="font-label text-label-lg text-on-surface"
            >
              Posição secundária (opcional)
            </label>
            <select
              id="posicao-secundaria"
              name="secondary_position"
              value={posicaoSecundaria}
              onChange={(evento) => setPosicaoSecundaria(evento.target.value)}
              className="min-h-[52px] px-space-4 rounded bg-surface-container border border-outline font-body text-body-lg font-semibold text-on-surface focus:border-carmim-600 focus:outline-none"
            >
              <option value="">Nenhuma</option>
              {POSICOES.map((posicao) => (
                <option key={posicao} value={posicao}>
                  {posicao}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-space-2">
            <label
              htmlFor="numero-camisa"
              className="font-label text-label-lg text-on-surface"
            >
              Número da camisa (opcional)
            </label>
            <input
              id="numero-camisa"
              name="jersey_number"
              type="number"
              min={0}
              max={99}
              inputMode="numeric"
              value={numeroDaCamisa}
              onChange={(evento) => setNumeroDaCamisa(evento.target.value)}
              className="min-h-[52px] px-space-4 rounded bg-surface-container border border-outline font-body text-body-lg font-semibold text-on-surface tabular-nums focus:border-carmim-600 focus:outline-none"
            />
          </div>

          {erro ? (
            <div className="flex flex-col gap-space-2">
              <p
                role="alert"
                className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
              >
                {erro}
              </p>
              <Link
                href="/cadastro/acesso"
                className="siena-press min-h-[44px] inline-flex items-center font-label text-label-lg text-carmim-600"
              >
                Voltar ao acesso
              </Link>
            </div>
          ) : null}

          <Botao
            variante="primario"
            type="submit"
            icone="arrow_forward"
            carregando={enviando}
            className="w-full min-h-[52px] rounded"
          >
            Continuar
          </Botao>
        </form>
      </div>
    </main>
  );
}
