'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import {
  avaliarSenha,
  criteriosFaltando,
  senhaAtendeAPolitica,
} from '@/lib/senha';

// A20 · Recuperar senha, conforme screens/a20-recuperar-senha/RecuperarSenha.html
// e D4. A recuperação é assistida pelo atendimento do clube: sem o link manual
// do admin, a tela só orienta o contato e o retorno a A02, sem chamar a API.
// Com "#acesso=<segredo>" o titular define a nova senha; o segredo é lido do
// fragmento, removido do endereço e enviado somente no corpo do POST de mesma
// origem, sem cache. O sucesso não emite sessão: o titular volta a A02.

const CAMINHO_DO_CONSUMO = '/api/auth/recuperacao';
const PARAMETRO_DO_ACESSO = 'acesso';
const MENSAGEM_DA_POLITICA =
  'A senha não atende à política: use pelo menos 9 caracteres, uma letra maiúscula, um número e um símbolo.';
const MENSAGEM_DE_ACESSO_INVALIDO =
  'Este link de recuperação está vencido, já foi usado ou foi substituído. Procure a administração do clube para receber um novo acesso.';
const MENSAGEM_DE_INDISPONIBILIDADE =
  'Não foi possível alterar a senha agora. Tente novamente ou procure a administração do clube.';

// lerSegredoDoFragmento lê só "#acesso=…" e não confunde o valor com a query.
function lerSegredoDoFragmento(): string {
  if (typeof window === 'undefined') {
    return '';
  }
  const fragmento = window.location.hash.replace(/^#/, '');
  if (fragmento === '') {
    return '';
  }
  const valores = new URLSearchParams(fragmento);
  return (valores.get(PARAMETRO_DO_ACESSO) ?? '').trim();
}

// limparFragmentoDoAcesso remove o segredo do endereço sem descartar o estado
// que o Next guarda em history.state, necessário para a navegação do app.
function limparFragmentoDoAcesso(): void {
  if (typeof window === 'undefined' || window.location.hash === '') {
    return;
  }
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${window.location.search}`,
  );
}

export default function PaginaRecuperarSenha() {
  // A renderização inicial (inclusive a do servidor) não conhece o fragmento:
  // o segredo só entra depois da montagem, sem divergir da hidratação.
  const [segredo, setSegredo] = useState('');
  const [senha, setSenha] = useState('');
  const [senhaVisivel, setSenhaVisivel] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  // Cada link adotado invalida as respostas da solicitação anterior. O
  // controlador aborta o POST em voo quando um novo acesso chega na mesma aba.
  const solicitacao = useRef(0);
  const controlador = useRef<AbortController | null>(null);

  useEffect(() => {
    function adotarAcessoDoEndereco() {
      const novo = lerSegredoDoFragmento();
      if (novo === '') {
        if (window.location.hash !== '') {
          limparFragmentoDoAcesso();
        }
        return;
      }

      solicitacao.current += 1;
      controlador.current?.abort();
      controlador.current = null;

      setSegredo(novo);
      setSenha('');
      setSenhaVisivel(false);
      setEnviando(false);
      setErro(null);
      setSucesso(null);
      // O segredo fica só em memória; o endereço registrado não o conserva.
      limparFragmentoDoAcesso();
    }

    adotarAcessoDoEndereco();
    window.addEventListener('hashchange', adotarAcessoDoEndereco);
    return () => {
      window.removeEventListener('hashchange', adotarAcessoDoEndereco);
      solicitacao.current += 1;
      controlador.current?.abort();
    };
  }, []);

  async function aoSalvar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando || segredo === '') {
      return;
    }

    setErro(null);
    setSucesso(null);

    const faltando = criteriosFaltando(avaliarSenha(senha));
    if (!senhaAtendeAPolitica(senha)) {
      setErro(
        `A senha precisa ter ${faltando.join(', ')}. Confira os critérios da política.`,
      );
      return;
    }

    const identificacao = solicitacao.current + 1;
    solicitacao.current = identificacao;
    controlador.current?.abort();
    const pedido = new AbortController();
    controlador.current = pedido;

    setEnviando(true);
    try {
      const resposta = await fetch(CAMINHO_DO_CONSUMO, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: segredo, password: senha }),
        cache: 'no-store',
        credentials: 'same-origin',
        signal: pedido.signal,
      });

      // Um link novo pode ter chegado durante a espera: a resposta do acesso
      // anterior não pode alterar a senha exibida nem o token adotado.
      if (identificacao !== solicitacao.current) {
        return;
      }

      if (resposta.ok) {
        setSegredo('');
        setSenha('');
        setSenhaVisivel(false);
        setSucesso(
          'Senha alterada com sucesso. Entre novamente com a nova senha.',
        );
        return;
      }

      const corpo = (await resposta.json().catch(() => null)) as {
        error?: { code?: string };
      } | null;
      if (identificacao !== solicitacao.current) {
        return;
      }

      if (resposta.status === 410 || corpo?.error?.code === 'recovery_invalid') {
        // O acesso vencido, usado ou substituído não permite nova tentativa:
        // a senha e o segredo saem da memória e a tela volta à orientação de
        // contato com a administração.
        setSegredo('');
        setSenha('');
        setSenhaVisivel(false);
        setErro(MENSAGEM_DE_ACESSO_INVALIDO);
        return;
      }
      if (
        resposta.status === 422 ||
        corpo?.error?.code === 'invalid_password'
      ) {
        // A política é a mesma da API; o acesso continua válido para a nova
        // tentativa do titular.
        setErro(MENSAGEM_DA_POLITICA);
        return;
      }
      setErro(MENSAGEM_DE_INDISPONIBILIDADE);
    } catch {
      if (identificacao === solicitacao.current) {
        setErro(MENSAGEM_DE_INDISPONIBILIDADE);
      }
    } finally {
      if (controlador.current === pedido) {
        controlador.current = null;
      }
      if (identificacao === solicitacao.current) {
        setEnviando(false);
      }
    }
  }

  return (
    <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col justify-between gap-space-6 bg-surface">
      <div className="flex flex-col gap-space-6 siena-stagger">
        <header className="flex items-center justify-between">
          <Link
            href="/login"
            aria-label="Voltar ao login"
            className="siena-press w-11 h-11 rounded-full bg-surface-container border border-outline flex items-center justify-center text-on-surface"
          >
            <Icone nome="chevron_left" className="text-[20px]" />
          </Link>
          <div className="flex items-center gap-1.5" aria-hidden="true">
            <span
              className={`h-1.5 rounded-full transition-all duration-padrao ${
                segredo === '' && sucesso === null
                  ? 'w-6 bg-carmim-600'
                  : 'w-2.5 bg-outline-variant'
              }`}
            />
            <span
              className={`h-1.5 rounded-full transition-all duration-padrao ${
                segredo !== '' || sucesso !== null
                  ? 'w-6 bg-carmim-600'
                  : 'w-2.5 bg-outline-variant'
              }`}
            />
          </div>
        </header>

        <div className="flex flex-col gap-space-4">
          <div className="flex flex-col gap-space-2">
            <div className="w-12 h-12 rounded-sm bg-carmim-100 text-carmim-600 flex items-center justify-center">
              <Icone nome="lock_reset" className="text-[24px]" />
            </div>
            <h1 className="font-headline text-headline-lg text-on-surface">
              Recuperar senha
            </h1>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              A recuperação é feita pelo atendimento do clube. Procure a
              administração do clube para verificar sua identidade e receber,
              de forma manual, um link temporário de uso único.
            </p>
          </div>

          {segredo === '' && sucesso === null && erro !== null && (
            <p
              role="alert"
              className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              {erro}
            </p>
          )}

          {segredo === '' && sucesso === null && (
            <Card className="flex flex-col gap-space-3">
              <div className="flex items-center gap-space-2 text-on-surface">
                <Icone
                  nome="support_agent"
                  className="text-[22px] text-carmim-600"
                />
                <h2 className="font-title text-title-lg">
                  Fale com a administração
                </h2>
              </div>
              <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                O clube confere a identidade do titular pelos meios que já usa
                antes de emitir o link. O link vale por 30 minutos, é de uso
                único e não é enviado automaticamente por e-mail.
              </p>
              <Link
                href="/login"
                className="siena-press min-h-[52px] w-full rounded-md border border-outline bg-surface-container text-carmim-600 flex items-center justify-center gap-space-2 px-space-5 font-label text-label-lg"
              >
                Voltar ao login
              </Link>
            </Card>
          )}

          {segredo !== '' && sucesso === null && (
            <form className="flex flex-col gap-space-4" onSubmit={aoSalvar} noValidate>
              <div className="flex flex-col gap-space-1">
                <h2 className="font-title text-title-lg text-on-surface">
                  Nova senha
                </h2>
                <p className="font-body text-body-lg text-on-surface-variant">
                  Escolha uma senha que atenda aos critérios.
                </p>
              </div>

              <ul className="grid grid-cols-2 gap-x-space-3 gap-y-space-2 rounded bg-surface-container-low px-space-3 py-space-2 font-body text-body-sm">
                {avaliarSenha(senha).map((criterio) => (
                  <li
                    key={criterio.rotulo}
                    className={`flex items-center gap-space-2 ${
                      criterio.atendido
                        ? 'text-sucesso'
                        : 'text-on-surface-variant'
                    }`}
                  >
                    <Icone
                      nome={
                        criterio.atendido
                          ? 'check_circle'
                          : 'radio_button_unchecked'
                      }
                      className="text-[18px]"
                    />
                    <span>{criterio.rotulo}</span>
                    <span className="sr-only">
                      {criterio.atendido ? ' — Atendido' : ' — Não atendido'}
                    </span>
                  </li>
                ))}
              </ul>

              <div className="flex flex-col gap-space-2">
                <label
                  htmlFor="nova-senha"
                  className="font-label text-label-lg text-on-surface"
                >
                  Nova senha
                </label>
                <div className="flex items-center gap-space-3 min-h-[52px] px-space-4 rounded bg-surface-container border border-outline focus-within:border-carmim-600">
                  <Icone
                    nome="lock"
                    className="text-[20px] text-on-surface-variant"
                  />
                  <input
                    id="nova-senha"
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
              </div>

              {erro !== null && (
                <p
                  role="alert"
                  className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                >
                  {erro}
                </p>
              )}

              <Botao
                variante="primario"
                type="submit"
                icone="check"
                carregando={enviando}
                className="w-full min-h-[52px]"
              >
                Salvar nova senha
              </Botao>

              <Link
                href="/login"
                className="siena-press min-h-[44px] w-full rounded-md inline-flex items-center justify-center font-label text-label-lg text-on-surface-variant"
              >
                Voltar ao login
              </Link>
            </form>
          )}

          {sucesso !== null && (
            <Card className="flex flex-col gap-space-3">
              <div className="flex items-center gap-space-2 text-on-surface">
                <Icone nome="check_circle" className="text-[22px] text-sucesso" />
                <h2 className="font-title text-title-lg">Senha redefinida</h2>
              </div>
              <p
                role="status"
                className="rounded-sm bg-sucesso-suave px-space-3 py-space-2 font-body text-body-sm text-sucesso"
              >
                {sucesso}
              </p>
              <Link
                href="/login"
                className="siena-press min-h-[52px] w-full rounded-md bg-carmim-600 hover:bg-carmim-800 text-on-primary flex items-center justify-center gap-space-2 px-space-5 font-label text-label-lg"
              >
                Voltar ao login
              </Link>
            </Card>
          )}
        </div>
      </div>

      <footer className="pt-space-6 pb-space-2 text-center">
        <Link
          href="/login"
          className="siena-press min-h-[44px] w-full rounded-md inline-flex items-center justify-center font-label text-label-lg text-on-surface-variant"
        >
          Lembrei minha senha ·{' '}
          <span className="text-carmim-600 ml-1">Voltar ao login</span>
        </Link>
      </footer>
    </main>
  );
}
