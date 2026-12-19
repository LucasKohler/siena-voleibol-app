/// <reference types="next/image-types/global" />
'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { Botao } from '@/components/ui/botao';
import { Icone } from '@/components/ui/icone';
import {
  destinoPosAutenticacao,
  type EstadoDaSessao,
} from '@/lib/sessao-api';
import escudo from '../../../assets/images/escudo_ae_siena.png';

// A02 · Entrar no Siena, conforme screens/a02-login/Login.html. O envio é um
// POST de mesma origem para /api/auth/login (o Next encaminha /api/* à API);
// identificador desconhecido e senha incorreta compartilham a mesma mensagem
// genérica. O Google navega pelo formulário para /api/auth/google/start, sem
// fetch entre origens, e o retorno em erro chega como /login?erro=google. A
// resposta de sucesso traz o estado da sessão e o fluxo de sessão do web (15.2)
// decide o destino: o atleta ativo vai a /inicio, o pendente a A06, o admin
// ativo a B02 e o coach a A01, como na entrada A01 e no retorno do Google.

const mensagemGenerica = 'E-mail, telefone ou senha incorretos.';
const mensagemDeIndisponibilidade = 'Não foi possível entrar agora. Tente novamente.';
const mensagemDeSucesso = 'Entrada confirmada.';
const mensagemErroGoogle =
  'Não foi possível entrar com o Google. Volte ao login e tente novamente.';
const mensagemContaRecusada =
  'Sua conta foi recusada. Procure a administração do clube para revisar a situação.';

function motivoDoRetorno(parametros: URLSearchParams): 'google' | 'recusado' | null {
  const erro = parametros.get('erro');
  if (erro === 'recusado') {
    return 'recusado';
  }
  if (erro === 'google') {
    return 'google';
  }
  return null;
}

export default function PaginaLogin() {
  return (
    <Suspense fallback={null}>
      <TelaDeLogin />
    </Suspense>
  );
}

function TelaDeLogin() {
  const router = useRouter();
  const parametros = useSearchParams();
  const [erroDoRetorno, setErroDoRetorno] = useState<'google' | 'recusado' | null>(
    () => motivoDoRetorno(parametros),
  );
  const [identificador, setIdentificador] = useState('');
  const [senha, setSenha] = useState('');
  const [senhaVisivel, setSenhaVisivel] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando) {
      return;
    }

    setErro(null);
    setSucesso(null);
    // O alerta do retorno Google pertence à tentativa anterior; a submissão
    // local não deve exibir erro junto de um sucesso.
    setErroDoRetorno(null);
    setEnviando(true);

    try {
      const resposta = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: identificador, password: senha }),
      });

      if (resposta.status === 401) {
        setErro(mensagemGenerica);
        return;
      }
      if (resposta.status === 403) {
        // A API distingue a conta recusada da falha genérica: credenciais
        // válidas de uma conta recusada não emitem sessão e pedem contato com
        // a administração do clube.
        const corpo = (await resposta.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        setErro(
          corpo?.error?.code === 'account_rejected'
            ? mensagemContaRecusada
            : mensagemDeIndisponibilidade,
        );
        return;
      }
      if (resposta.status === 429) {
        // A API pausa o login por senha e informa o tempo restante inteiro em
        // segundos. A20 continua acessível durante a espera.
        const espera = Number(resposta.headers.get('Retry-After'));
        const segundos = Number.isFinite(espera) && espera > 0 ? Math.ceil(espera) : 60;
        setErro(
          `Muitas tentativas. Aguarde ${segundos} ${
            segundos === 1 ? 'segundo' : 'segundos'
          } para tentar novamente.`,
        );
        return;
      }
      if (!resposta.ok) {
        setErro(mensagemDeIndisponibilidade);
        return;
      }

      // A sessão já foi emitida pelo cookie siena_sessao. A resposta de
      // sucesso traz o estado da conta e o fluxo de sessão decide a etapa
      // permitida: Início para o atleta ativo, A06 para o pendente, B02 para o
      // admin ativo e A01 para o coach. Sem destino definido a tela apenas
      // confirma a entrada.
      const estado = (await resposta.json().catch(() => null)) as
        | EstadoDaSessao
        | null;
      const destino = destinoPosAutenticacao(estado);
      setSenha('');
      if (destino !== null) {
        router.replace(destino);
        return;
      }

      setSucesso(mensagemDeSucesso);
    } catch {
      setErro(mensagemDeIndisponibilidade);
    } finally {
      setEnviando(false);
    }
  }

  return (
    <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col justify-between gap-space-6 bg-surface">
      <div className="flex flex-col gap-space-6 siena-fade-slide">
      <header className="flex items-center">
        <Link
          href="/"
          aria-label="Voltar"
          className="siena-press w-11 h-11 rounded-full bg-surface-container border border-outline flex items-center justify-center text-on-surface"
        >
          <Icone nome="chevron_left" className="text-[20px]" />
        </Link>
      </header>

      <div className="flex flex-col gap-space-3">
        <div className="w-14 h-14 rounded-full bg-surface-container border border-outline p-0.5 flex items-center justify-center">
          <Image
            src={escudo}
            alt="Escudo do A.E. Siena Voleibol"
            className="h-full w-full rounded-full object-contain"
          />
        </div>
        <div className="flex flex-col gap-space-1">
          <h1 className="font-headline text-headline-lg text-on-surface">Entrar no Siena</h1>
          <p className="font-body text-body-lg text-on-surface-variant">
            Use seu e-mail ou telefone e senha.
          </p>
        </div>
      </div>

      <form className="flex flex-col gap-space-4" onSubmit={aoEnviar} noValidate>
        <div className="flex flex-col gap-space-2">
          <label
            htmlFor="identificador"
            className="font-label text-label-lg text-on-surface"
          >
            E-mail ou telefone
          </label>
          <div className="flex items-center gap-space-3 min-h-[52px] px-space-4 rounded bg-surface-container border border-outline focus-within:border-carmim-600">
            <Icone nome="call" className="text-[20px] text-on-surface-variant" />
            <input
              id="identificador"
              name="identifier"
              type="text"
              autoComplete="username"
              inputMode="email"
              value={identificador}
              onChange={(evento) => setIdentificador(evento.target.value)}
              className="w-full bg-transparent border-0 p-0 font-body text-body-lg font-semibold text-on-surface tabular-nums focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-col gap-space-2">
          <label htmlFor="senha" className="font-label text-label-lg text-on-surface">
            Senha
          </label>
          <div className="flex items-center gap-space-3 min-h-[52px] px-space-4 rounded bg-surface-container border border-outline focus-within:border-carmim-600">
            <Icone nome="lock" className="text-[20px] text-on-surface-variant" />
            <input
              id="senha"
              name="password"
              type={senhaVisivel ? 'text' : 'password'}
              autoComplete="current-password"
              value={senha}
              onChange={(evento) => setSenha(evento.target.value)}
              className="w-full bg-transparent border-0 p-0 font-body text-body-lg font-semibold text-on-surface focus:outline-none"
            />
            <button
              type="button"
              aria-label={senhaVisivel ? 'Ocultar senha' : 'Mostrar senha'}
              aria-pressed={senhaVisivel}
              onClick={() => setSenhaVisivel((visivel) => !visivel)}
              className="siena-press w-9 h-9 -mr-1 rounded-full flex items-center justify-center text-on-surface-variant"
            >
              <Icone nome={senhaVisivel ? 'visibility_off' : 'visibility'} className="text-[20px]" />
            </button>
          </div>
        </div>

        {erro || erroDoRetorno ? (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erro ??
              (erroDoRetorno === 'recusado'
                ? mensagemContaRecusada
                : mensagemErroGoogle)}
          </p>
        ) : null}

        {sucesso ? (
          <p
            role="status"
            className="rounded-sm bg-sucesso-suave px-space-3 py-space-2 font-body text-body-sm text-sucesso"
          >
            {sucesso}
          </p>
        ) : null}

        <div className="flex items-center justify-end">
          <Link
            href="/recuperar-senha"
            className="siena-press min-h-[44px] inline-flex items-center font-label text-label-lg text-carmim-600"
          >
            Esqueci minha senha
          </Link>
        </div>

        <Botao
          variante="primario"
          type="submit"
          icone="arrow_forward"
          carregando={enviando}
          className="w-full min-h-[52px]"
        >
          Entrar
        </Botao>
      </form>

      <div className="flex flex-col gap-space-4">
        <div className="flex items-center gap-space-3 text-on-surface-variant">
          <span className="h-px flex-1 bg-outline" aria-hidden="true" />
          <span className="font-body text-body-sm">ou</span>
          <span className="h-px flex-1 bg-outline" aria-hidden="true" />
        </div>

        <form action="/api/auth/google/start" method="post">
          <Botao variante="secundario" type="submit" className="w-full min-h-[52px]">
            <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#EA4335"
                d="M12 5c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 1.09 14.97 0 12 0 7.39 0 3.44 2.64 1.54 6.5l3.66 2.84C6.06 6.73 8.79 5 12 5z"
              />
              <path
                fill="#4285F4"
                d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58l3.71 2.88c2.17-2 3.71-4.94 3.71-8.7z"
              />
              <path
                fill="#FBBC05"
                d="M5.2 14.66A7.2 7.2 0 0 1 4.82 12c0-.93.16-1.83.38-2.66L1.54 6.5A11.96 11.96 0 0 0 0 12c0 1.93.46 3.75 1.54 5.5l3.66-2.84z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.71-2.88c-1.08.72-2.45 1.16-4.22 1.16-3.21 0-5.94-1.73-6.8-4.34L1.54 17.5C3.44 21.36 7.39 24 12 24z"
              />
            </svg>
            Continuar com Google
          </Botao>
        </form>

        <div className="flex items-center justify-center gap-space-1">
          <span className="font-body text-body-sm text-on-surface-variant">Não tem conta?</span>
          <Link
            href="/cadastro/acesso"
            className="siena-press min-h-[44px] inline-flex items-center px-space-1 font-label text-label-lg text-carmim-600"
          >
            Criar conta
          </Link>
        </div>
      </div>
      </div>

      <footer className="pt-space-6 pb-space-2 text-center">
        <p className="font-body text-body-sm leading-4 text-on-surface-variant text-pretty">
          Ao continuar você aceita os Termos e a Política de Privacidade.
        </p>
      </footer>
    </main>
  );
}
