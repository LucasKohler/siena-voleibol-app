'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Botao } from '@/components/ui/botao';
import { Icone } from '@/components/ui/icone';

// A03 · Crie seu acesso, conforme screens/a03-cadastro-acesso/CadastroAcesso.html
// e D1/D7. A política aprovada exige nove caracteres, uma letra maiúscula, um
// número e um símbolo, validada aqui e novamente na API. O rascunho só guarda o
// hash; a conta nasce em A05.

type RespostaDeErro = {
  error?: {
    code?: string;
    message?: string;
  };
};

type CriterioDeSenha = {
  rotulo: string;
  falta: string;
  atendido: boolean;
};

// A mesma política da API em Go: comprimento em runas e as categorias Unicode
// Lu (maiúscula), Nd (número) e P/S (símbolo).
function avaliarSenha(senha: string): CriterioDeSenha[] {
  return [
    {
      rotulo: 'Pelo menos 9 caracteres',
      falta: 'pelo menos 9 caracteres',
      atendido: [...senha].length >= 9,
    },
    {
      rotulo: 'Letra maiúscula',
      falta: 'uma letra maiúscula',
      atendido: /\p{Lu}/u.test(senha),
    },
    {
      rotulo: 'Um número',
      falta: 'um número',
      atendido: /\p{Nd}/u.test(senha),
    },
    {
      rotulo: 'Um símbolo',
      falta: 'um símbolo',
      atendido: /[\p{P}\p{S}]/u.test(senha),
    },
  ];
}

function criteriosFaltando(criterios: CriterioDeSenha[]): string[] {
  return criterios.filter((criterio) => !criterio.atendido).map((criterio) => criterio.falta);
}

export default function PaginaCadastroAcesso() {
  const router = useRouter();
  const [identificador, setIdentificador] = useState('');
  const [segundoContato, setSegundoContato] = useState('');
  const [senha, setSenha] = useState('');
  const [confirmacao, setConfirmacao] = useState('');
  const [senhaVisivel, setSenhaVisivel] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [identificadorEmUso, setIdentificadorEmUso] = useState(false);
  const [sessaoAtiva, setSessaoAtiva] = useState(false);
  const [enviando, setEnviando] = useState(false);

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando) {
      return;
    }

    setErro(null);
    setIdentificadorEmUso(false);
    setSessaoAtiva(false);

    const faltando = criteriosFaltando(avaliarSenha(senha));
    if (faltando.length > 0) {
      setErro(
        `A senha precisa ter ${faltando.join(', ')}. Confira os critérios da política.`,
      );
      return;
    }
    if (senha !== confirmacao) {
      setErro('As senhas não coincidem.');
      return;
    }
    if (identificador.trim() === '') {
      setErro('Informe o e-mail ou telefone para criar o acesso.');
      return;
    }

    setEnviando(true);
    try {
      const resposta = await fetch('/api/cadastro/acesso', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: identificador,
          ...(segundoContato.trim() !== ''
            ? { secondary_identifier: segundoContato }
            : {}),
          password: senha,
        }),
      });

      if (resposta.ok) {
        router.push('/cadastro/dados');
        return;
      }

      const corpo = (await resposta.json().catch(() => null)) as
        | RespostaDeErro
        | null;
      const codigo = corpo?.error?.code;

      if (resposta.status === 409 && codigo === 'session_active') {
        setSessaoAtiva(true);
        setErro(
          'Você já está em uma sessão ativa. Saia da conta antes de criar outro acesso.',
        );
        return;
      }
      if (resposta.status === 409 && codigo === 'identifier_in_use') {
        setIdentificadorEmUso(true);
        setErro(
          'Este e-mail ou telefone já está registrado. Entre para continuar.',
        );
        return;
      }
      if (resposta.status === 422 && codigo === 'invalid_password') {
        setErro(
          'A senha não atende à política: use pelo menos 9 caracteres, uma letra maiúscula, um número e um símbolo.',
        );
        return;
      }
      if (resposta.status === 422) {
        setErro('Confira o e-mail, o telefone e a senha informados.');
        return;
      }
      setErro('Não foi possível criar o acesso agora. Tente novamente.');
    } catch {
      setErro('Não foi possível criar o acesso agora. Tente novamente.');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col gap-space-5 bg-surface">
      <header className="flex flex-col gap-space-4">
        <Link
          href="/"
          aria-label="Voltar"
          className="siena-press w-11 h-11 rounded-full bg-surface-container border border-outline flex items-center justify-center text-on-surface"
        >
          <Icone nome="chevron_left" className="text-[20px]" />
        </Link>
        <div className="flex flex-col gap-space-2">
          <div className="grid grid-cols-4 gap-space-2" aria-hidden="true">
            <div className="h-1 rounded-full bg-carmim-600" />
            <div className="h-1 rounded-full bg-outline-variant" />
            <div className="h-1 rounded-full bg-outline-variant" />
            <div className="h-1 rounded-full bg-outline-variant" />
          </div>
          <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
            Etapa 1 de 4
          </span>
        </div>
      </header>

      <div className="flex flex-col gap-space-1">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Crie seu acesso
        </h1>
        <p className="font-body text-body-lg text-on-surface-variant">
          Você vai entrar com e-mail ou celular e senha.
        </p>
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
              className="w-full bg-transparent border-0 p-0 font-body text-body-lg font-semibold text-on-surface focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-col gap-space-2">
          <label
            htmlFor="segundo-contato"
            className="font-label text-label-lg text-on-surface"
          >
            Segundo contato (opcional)
          </label>
          <div className="flex items-center gap-space-3 min-h-[52px] px-space-4 rounded bg-surface-container border border-outline focus-within:border-carmim-600">
            <Icone
              nome="alternate_email"
              className="text-[20px] text-on-surface-variant"
            />
            <input
              id="segundo-contato"
              name="secondary_identifier"
              type="text"
              autoComplete="off"
              value={segundoContato}
              onChange={(evento) => setSegundoContato(evento.target.value)}
              className="w-full bg-transparent border-0 p-0 font-body text-body-lg font-semibold text-on-surface focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-col gap-space-2">
          <label htmlFor="senha" className="font-label text-label-lg text-on-surface">
            Criar senha
          </label>
          <div className="flex items-center gap-space-3 min-h-[52px] px-space-4 rounded bg-surface-container border border-outline focus-within:border-carmim-600">
            <Icone nome="lock" className="text-[20px] text-on-surface-variant" />
            <input
              id="senha"
              name="password"
              type={senhaVisivel ? 'text' : 'password'}
              autoComplete="new-password"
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
              <Icone
                nome={senhaVisivel ? 'visibility_off' : 'visibility'}
                className="text-[20px]"
              />
            </button>
          </div>

          <ul className="grid grid-cols-2 gap-x-space-3 gap-y-space-2 pt-space-1 font-body text-body-sm">
            {avaliarSenha(senha).map((criterio) => (
              <li
                key={criterio.rotulo}
                className={`flex items-center gap-space-2 ${
                  criterio.atendido ? 'text-sucesso' : 'text-on-surface-variant'
                }`}
              >
                <Icone
                  nome={criterio.atendido ? 'check_circle' : 'radio_button_unchecked'}
                  className="text-[18px]"
                />
                <span>{criterio.rotulo}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-col gap-space-2">
          <label
            htmlFor="confirmacao"
            className="font-label text-label-lg text-on-surface"
          >
            Confirmar senha
          </label>
          <div className="flex items-center gap-space-3 min-h-[52px] px-space-4 rounded bg-surface-container border border-outline focus-within:border-carmim-600">
            <Icone nome="lock" className="text-[20px] text-on-surface-variant" />
            <input
              id="confirmacao"
              name="password_confirmation"
              type={senhaVisivel ? 'text' : 'password'}
              autoComplete="new-password"
              value={confirmacao}
              onChange={(evento) => setConfirmacao(evento.target.value)}
              className="w-full bg-transparent border-0 p-0 font-body text-body-lg font-semibold text-on-surface focus:outline-none"
            />
          </div>
        </div>

        {erro ? (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erro}
          </p>
        ) : null}

        {sessaoAtiva ? <BotaoSair className="w-full" /> : null}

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

      <div className="flex items-center gap-space-3 text-on-surface-variant">
        <span className="h-px flex-1 bg-outline" aria-hidden="true" />
        <span className="font-body text-body-sm">ou</span>
        <span className="h-px flex-1 bg-outline" aria-hidden="true" />
      </div>

      <div className="flex flex-col gap-space-3 items-center">
        <form action="/api/auth/google/start" method="post" className="w-full">
          <Botao
            variante="secundario"
            type="submit"
            className="w-full min-h-[52px] rounded"
          >
            <svg
              className="h-5 w-5 shrink-0"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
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
            Cadastrar com Google
          </Botao>
        </form>
        <p className="font-body text-body-sm text-on-surface-variant text-center">
          Com Google, seu nome já vem preenchido.
        </p>
      </div>

      <div className="flex items-center justify-center gap-space-1 pt-space-2">
        <span className="font-body text-body-sm text-on-surface-variant">
          {identificadorEmUso ? 'Já tem uma conta?' : 'Já tem conta?'}
        </span>
        <Link
          href="/login"
          className="siena-press min-h-[44px] inline-flex items-center px-space-1 font-label text-label-lg text-carmim-600"
        >
          Entrar
        </Link>
      </div>
    </main>
  );
}
