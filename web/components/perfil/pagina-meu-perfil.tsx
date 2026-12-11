'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { ControleDePush } from '@/components/pwa/controle-de-push';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { useToast } from '@/components/ui/toast';
import { AvatarDoPerfil } from './avatar-do-perfil';

// A22 · Meu Perfil, conforme screens/a22-meu-perfil/MeuPerfil.html e D4.
// A tela lê e grava GET/PATCH /api/atleta/meu-perfil de mesma origem e sem
// cache. O titular vem sempre da sessão; a revisão devolvida pela API é a
// precondição do próximo salvamento. Dados e preferências são enviados em um
// único PATCH, com feedback após a confirmação. Um 409 bloqueia o envio e
// oferece recarregar os dados; uma releitura malsucedida mantém o conflito e o
// rascunho. As opções de push do formulário salvam a preferência da conta; a
// inscrição da instalação é uma ação explícita e separada, oferecida pelo
// ControleDePush abaixo do formulário. Salvar A22 nunca inscreve o navegador.
// "Sair da conta" reutiliza o BotaoSair da Change 2, que encerra a sessão e
// volta a A01. O atalho "Modo Admin" da referência fica fora da experiência de
// atleta pelo RBAC publicado.

const POSICOES = ['Levantador', 'Ponteiro', 'Oposto', 'Central', 'Líbero'];
const CAMINHO_DO_PERFIL = '/api/atleta/meu-perfil';
const MENSAGEM_DE_FALHA_NA_RECUPERACAO =
  'Não foi possível recarregar o perfil. Tente novamente em instantes.';

type AtletaDoPerfil = {
  name: string;
  birth_date: string;
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
  contact_phone: string | null;
};

type CategoriaDoPerfil = {
  id: string;
  name: string;
  gender: string;
  level: string;
};

type PreferenciasDoPerfil = {
  push_training_reminders: boolean;
  push_league_and_billing: boolean;
};

type Perfil = {
  athlete: AtletaDoPerfil;
  category: CategoriaDoPerfil;
  preferences: PreferenciasDoPerfil;
  revision: number;
};

type Formulario = {
  nome: string;
  nascimento: string;
  posicaoPrincipal: string;
  posicaoSecundaria: string;
  camisa: string;
  contato: string;
  lembreteDeTreino: boolean;
  ligaECobranca: boolean;
};

type Tela = 'carregando' | 'formulario' | 'restrito' | 'sessao' | 'erro';

type Falha =
  | { tipo: 'campo'; campo: string; mensagem: string }
  | { tipo: 'conflito' }
  | { tipo: 'geral'; mensagem: string };

type ResultadoDaLeitura =
  | { tipo: 'ok'; perfil: Perfil }
  | { tipo: 'sessao' }
  | { tipo: 'restrito' }
  | { tipo: 'erro' };

type RespostaDeErro = {
  error?: {
    code?: string;
    message?: string;
    field?: string;
  };
};

const ID_DO_CAMPO: Record<keyof Formulario, string> = {
  nome: 'perfil-nome',
  nascimento: 'perfil-nascimento',
  posicaoPrincipal: 'perfil-posicao-principal',
  posicaoSecundaria: 'perfil-posicao-secundaria',
  camisa: 'perfil-camisa',
  contato: 'perfil-contato',
  lembreteDeTreino: 'perfil-lembrete-treino',
  ligaECobranca: 'perfil-liga-cobranca',
};

const CAMPO_DO_FORMULARIO: Record<string, keyof Formulario> = {
  name: 'nome',
  birth_date: 'nascimento',
  primary_position: 'posicaoPrincipal',
  secondary_position: 'posicaoSecundaria',
  jersey_number: 'camisa',
  contact_phone: 'contato',
};

const MENSAGENS_DE_CAMPO: Record<string, string> = {
  name: 'Informe o nome completo.',
  birth_date: 'Informe uma data de nascimento válida.',
  primary_position: 'Escolha uma posição principal válida.',
  secondary_position: 'Escolha uma posição secundária válida.',
  jersey_number: 'Informe um número de camisa entre 0 e 99.',
  contact_phone: 'Informe um celular válido com DDD.',
  revision: 'Recarregue o perfil antes de salvar.',
  push_training_reminders: 'Não foi possível salvar as preferências.',
  push_league_and_billing: 'Não foi possível salvar as preferências.',
};

function mensagemDoCampo(campo: string): string {
  return (
    MENSAGENS_DE_CAMPO[campo] ?? 'Confira os dados informados e tente de novo.'
  );
}

function vazioParaNulo(valor: string): string | null {
  const limpo = valor.trim();
  return limpo === '' ? null : limpo;
}

// O contato é persistido em E.164. No formulário, o número brasileiro é
// mostrado na formatação usual de A22; outras formas seguem como vieram.
function formatarContato(contato: string | null): string {
  if (contato === null) {
    return '';
  }
  const brasileiro = contato.match(/^\+55(\d{2})(\d{4,5})(\d{4})$/);
  if (brasileiro === null) {
    return contato;
  }
  const [, ddd, prefixo, sufixo] = brasileiro;
  return `(${ddd}) ${prefixo}-${sufixo}`;
}

function dataBrasileira(data: string): string {
  const [ano, mes, dia] = data.split('-');
  if (!ano || !mes || !dia) {
    return data;
  }
  return `${dia}/${mes}/${ano}`;
}

function rotuloDaCategoria(categoria: CategoriaDoPerfil): string {
  const nivel =
    categoria.level === 'competition'
      ? 'Competição'
      : categoria.level === 'base'
        ? 'Base'
        : categoria.level;
  const genero =
    categoria.gender === 'male'
      ? 'Masculino'
      : categoria.gender === 'female'
        ? 'Feminino'
        : categoria.gender;
  return `${nivel} · ${genero}`;
}

function ehTextoOuNulo(valor: unknown): valor is string | null {
  return valor === null || typeof valor === 'string';
}

function ehPerfil(valor: unknown): valor is Perfil {
  if (valor === null || typeof valor !== 'object') {
    return false;
  }
  const perfil = valor as Record<string, unknown>;
  const atleta = perfil.athlete as Record<string, unknown> | null | undefined;
  const categoria = perfil.category as
    | Record<string, unknown>
    | null
    | undefined;
  const preferencias = perfil.preferences as
    | Record<string, unknown>
    | null
    | undefined;
  if (
    atleta === null ||
    atleta === undefined ||
    categoria === null ||
    categoria === undefined ||
    preferencias === null ||
    preferencias === undefined
  ) {
    return false;
  }
  return (
    typeof atleta.name === 'string' &&
    typeof atleta.birth_date === 'string' &&
    typeof atleta.primary_position === 'string' &&
    ehTextoOuNulo(atleta.secondary_position) &&
    (atleta.jersey_number === null ||
      typeof atleta.jersey_number === 'number') &&
    ehTextoOuNulo(atleta.contact_phone) &&
    typeof categoria.id === 'string' &&
    typeof categoria.name === 'string' &&
    typeof categoria.gender === 'string' &&
    typeof categoria.level === 'string' &&
    typeof preferencias.push_training_reminders === 'boolean' &&
    typeof preferencias.push_league_and_billing === 'boolean' &&
    typeof perfil.revision === 'number' &&
    perfil.revision > 0
  );
}

function formularioAPartirDe(perfil: Perfil): Formulario {
  return {
    nome: perfil.athlete.name,
    nascimento: perfil.athlete.birth_date,
    posicaoPrincipal: perfil.athlete.primary_position,
    posicaoSecundaria: perfil.athlete.secondary_position ?? '',
    camisa:
      perfil.athlete.jersey_number === null
        ? ''
        : String(perfil.athlete.jersey_number),
    contato: formatarContato(perfil.athlete.contact_phone),
    lembreteDeTreino: perfil.preferences.push_training_reminders,
    ligaECobranca: perfil.preferences.push_league_and_billing,
  };
}

function campoInvalido(formulario: Formulario): string | null {
  if (formulario.nome.trim() === '') {
    return 'name';
  }
  if (formulario.nascimento.trim() === '') {
    return 'birth_date';
  }
  if (!POSICOES.includes(formulario.posicaoPrincipal)) {
    return 'primary_position';
  }
  if (
    formulario.posicaoSecundaria !== '' &&
    !POSICOES.includes(formulario.posicaoSecundaria)
  ) {
    return 'secondary_position';
  }
  const camisa = formulario.camisa.trim();
  if (camisa !== '' && (!/^\d{1,2}$/.test(camisa) || Number(camisa) > 99)) {
    return 'jersey_number';
  }
  return null;
}

async function lerPerfil(): Promise<ResultadoDaLeitura> {
  try {
    const resposta = await fetch(CAMINHO_DO_PERFIL, {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (resposta.status === 401) {
      return { tipo: 'sessao' };
    }
    if (resposta.status === 403) {
      return { tipo: 'restrito' };
    }
    if (!resposta.ok) {
      return { tipo: 'erro' };
    }
    const dados: unknown = await resposta.json().catch(() => null);
    return ehPerfil(dados) ? { tipo: 'ok', perfil: dados } : { tipo: 'erro' };
  } catch {
    return { tipo: 'erro' };
  }
}

function classesDoCampo(invalido: boolean): string {
  return `min-h-[48px] w-full rounded border bg-surface-container-low px-space-3 font-body text-body-lg font-semibold text-on-surface tabular-nums focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 ${
    invalido
      ? 'border-carmim-600'
      : 'border-outline focus:border-carmim-600'
  }`;
}

function Campo({
  id,
  rotulo,
  erro,
  children,
}: {
  id: string;
  rotulo: string;
  erro: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-space-1">
      <label
        htmlFor={id}
        className="font-label text-[12px] text-on-surface-variant"
      >
        {rotulo}
      </label>
      {children}
      {erro !== null && (
        <p
          id={`erro-${id}`}
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          {erro}
        </p>
      )}
    </div>
  );
}

function Cabecalho() {
  return (
    <header className="flex items-center gap-space-3">
      <Link
        href="/inicio"
        aria-label="Voltar para Início"
        className="siena-press flex h-11 w-11 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
      >
        <Icone nome="chevron_left" className="text-[20px]" />
      </Link>
      <h1 className="font-headline text-headline-lg text-on-surface">
        Meu Perfil
      </h1>
    </header>
  );
}

export function PaginaMeuPerfil() {
  const router = useRouter();
  const { mostrar } = useToast();
  const [tela, setTela] = useState<Tela>('carregando');
  const [perfil, setPerfil] = useState<Perfil | null>(null);
  const [formulario, setFormulario] = useState<Formulario | null>(null);
  const [revisao, setRevisao] = useState(0);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [falhaDaRecuperacao, setFalhaDaRecuperacao] = useState<string | null>(
    null,
  );
  const [salvando, setSalvando] = useState(false);
  const [recuperando, setRecuperando] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  // Os estados acima desabilitam os controles, mas um segundo evento no mesmo
  // ciclo ainda leria o valor antigo. As travas por ref impedem que dois PATCH
  // (ou duas releituras) usem a mesma revisão antes do primeiro render.
  const envioEmAndamento = useRef(false);
  const leituraEmAndamento = useRef(false);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      const resultado = await lerPerfil();
      if (!ativo) {
        return;
      }
      switch (resultado.tipo) {
        case 'ok':
          setPerfil(resultado.perfil);
          setRevisao(resultado.perfil.revision);
          setFormulario(formularioAPartirDe(resultado.perfil));
          setFalha(null);
          setFalhaDaRecuperacao(null);
          setTela('formulario');
          return;
        case 'sessao':
          setTela('sessao');
          router.replace('/login');
          return;
        case 'restrito':
          setTela('restrito');
          return;
        default:
          setTela('erro');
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

  function aplicarPerfil(dados: Perfil) {
    setPerfil(dados);
    setRevisao(dados.revision);
    setFormulario(formularioAPartirDe(dados));
  }

  function tentarNovamente() {
    setTela('carregando');
    setFalha(null);
    setFalhaDaRecuperacao(null);
    setTentativa((valor) => valor + 1);
  }

  async function recarregar() {
    if (recuperando || leituraEmAndamento.current) {
      return;
    }
    leituraEmAndamento.current = true;
    setRecuperando(true);
    setFalhaDaRecuperacao(null);
    try {
      const resultado = await lerPerfil();
      if (resultado.tipo === 'ok') {
        // A releitura confirmada é o único ponto que descarta o rascunho e
        // libera o formulário para um novo salvamento com a revisão atual.
        aplicarPerfil(resultado.perfil);
        setFalha(null);
      } else if (resultado.tipo === 'sessao') {
        setTela('sessao');
        router.replace('/login');
      } else if (resultado.tipo === 'restrito') {
        setTela('restrito');
      } else {
        // A falha de rede/servidor não resolve o conflito: mantém o alerta e o
        // rascunho, com o botão disponível para a próxima tentativa.
        setFalhaDaRecuperacao(MENSAGEM_DE_FALHA_NA_RECUPERACAO);
      }
    } finally {
      leituraEmAndamento.current = false;
      setRecuperando(false);
    }
  }

  function atualizarFormulario(parcial: Partial<Formulario>) {
    setFormulario((atual) =>
      atual === null ? atual : { ...atual, ...parcial },
    );
    setFalha((atual) => (atual?.tipo === 'campo' ? null : atual));
  }

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    // Depois de um 409, a revisão em memória está velha: nenhum envio é
    // permitido até a releitura confirmada. O mesmo bloqueio vale enquanto
    // qualquer pedido está em andamento.
    if (
      formulario === null ||
      salvando ||
      recuperando ||
      envioEmAndamento.current ||
      falha?.tipo === 'conflito'
    ) {
      return;
    }

    const campo = campoInvalido(formulario);
    if (campo !== null) {
      setFalha({ tipo: 'campo', campo, mensagem: mensagemDoCampo(campo) });
      return;
    }

    envioEmAndamento.current = true;
    setSalvando(true);
    setFalha(null);
    setFalhaDaRecuperacao(null);
    try {
      const resposta = await fetch(CAMINHO_DO_PERFIL, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          revision: revisao,
          name: formulario.nome.trim(),
          birth_date: formulario.nascimento,
          primary_position: formulario.posicaoPrincipal,
          secondary_position: vazioParaNulo(formulario.posicaoSecundaria),
          jersey_number:
            formulario.camisa.trim() === ''
              ? null
              : Number(formulario.camisa),
          contact_phone: vazioParaNulo(formulario.contato),
          push_training_reminders: formulario.lembreteDeTreino,
          push_league_and_billing: formulario.ligaECobranca,
        }),
      });

      if (resposta.status === 401) {
        setTela('sessao');
        router.replace('/login');
        return;
      }
      if (resposta.status === 403) {
        setTela('restrito');
        return;
      }
      if (resposta.status === 409) {
        setFalha({ tipo: 'conflito' });
        setFalhaDaRecuperacao(null);
        return;
      }
      if (!resposta.ok) {
        const corpo = (await resposta.json().catch(() => null)) as
          | RespostaDeErro
          | null;
        if (resposta.status === 400 || resposta.status === 422) {
          const campoRejeitado =
            typeof corpo?.error?.field === 'string' ? corpo.error.field : '';
          if (campoRejeitado !== '') {
            setFalha({
              tipo: 'campo',
              campo: campoRejeitado,
              mensagem: mensagemDoCampo(campoRejeitado),
            });
            return;
          }
          setFalha({
            tipo: 'geral',
            mensagem: 'Confira os dados informados e tente de novo.',
          });
          return;
        }
        setFalha({
          tipo: 'geral',
          mensagem: 'Não foi possível salvar agora. Tente novamente.',
        });
        return;
      }

      const dados: unknown = await resposta.json().catch(() => null);
      if (!ehPerfil(dados)) {
        setFalha({
          tipo: 'geral',
          mensagem:
            'As alterações foram salvas, mas não foi possível atualizar a tela. Recarregue a página.',
        });
        return;
      }
      aplicarPerfil(dados);
      setFalha(null);
      setFalhaDaRecuperacao(null);
      mostrar({ mensagem: 'Alterações salvas' });
    } catch {
      setFalha({
        tipo: 'geral',
        mensagem: 'Não foi possível salvar agora. Tente novamente.',
      });
    } finally {
      envioEmAndamento.current = false;
      setSalvando(false);
    }
  }

  const campoComFalha: keyof Formulario | null =
    falha?.tipo === 'campo'
      ? (CAMPO_DO_FORMULARIO[falha.campo] ?? null)
      : null;
  const mensagemDaFalha = falha?.tipo === 'campo' ? falha.mensagem : null;
  const invalido = (campo: keyof Formulario) => campoComFalha === campo;
  const descricaoDoErro = (campo: keyof Formulario) =>
    invalido(campo) ? `erro-${ID_DO_CAMPO[campo]}` : undefined;
  const erroDoCampo = (campo: keyof Formulario) =>
    invalido(campo) ? mensagemDaFalha : null;
  const mensagemGeral =
    falha?.tipo === 'geral'
      ? falha.mensagem
      : falha?.tipo === 'campo' && campoComFalha === null
        ? falha.mensagem
        : null;
  const conflitoPendente = falha?.tipo === 'conflito';
  const bloqueioDeEdicao = salvando || recuperando;

  return (
    <div className="flex w-full flex-1 flex-col">
      <main className="siena-stagger flex flex-1 flex-col gap-space-4 px-space-5 pb-space-5 pt-space-5">
        <Cabecalho />

        {tela === 'carregando' && (
          <p
            role="status"
            className="font-body text-body-lg text-on-surface-variant"
          >
            Carregando o seu perfil…
          </p>
        )}

        {tela === 'erro' && (
          <Card className="flex flex-col gap-space-3">
            <div className="flex items-center gap-space-2 text-on-surface">
              <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
              <h2 className="font-title text-title-lg">
                Não foi possível carregar o seu perfil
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
              Entre novamente para consultar e editar o seu perfil.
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
                Acesso restrito ao perfil
              </h2>
            </div>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Esta área é reservada ao atleta titular da própria ficha.
            </p>
            <Link
              href="/"
              className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
            >
              Voltar à entrada
            </Link>
          </Card>
        )}

        {tela === 'formulario' && formulario !== null && perfil !== null && (
          <>
            <section
              aria-label="Resumo do perfil"
              className="flex items-center gap-space-4 rounded-xl bg-noite p-space-5 text-on-primary"
            >
              <AvatarDoPerfil nome={perfil.athlete.name} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <h2 className="truncate font-headline text-headline-md text-on-primary">
                  {perfil.athlete.name}
                </h2>
                <span className="font-body text-body-sm text-pedra-300 tabular-nums">
                  {[
                    perfil.athlete.primary_position,
                    perfil.athlete.jersey_number === null
                      ? null
                      : `#${perfil.athlete.jersey_number}`,
                    dataBrasileira(perfil.athlete.birth_date),
                  ]
                    .filter(
                      (parte): parte is string =>
                        typeof parte === 'string' && parte !== '',
                    )
                    .join(' · ')}
                </span>
                <span className="mt-1 inline-flex items-center gap-1 self-start rounded-full bg-on-primary/10 px-2.5 py-0.5 font-label text-[11px] font-bold text-on-primary">
                  {rotuloDaCategoria(perfil.category)}
                </span>
              </div>
            </section>

            <form
              noValidate
              onSubmit={aoEnviar}
              className="flex flex-col gap-space-4"
            >
              <section className="flex flex-col gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4">
                <h2 className="font-label text-label-sm uppercase text-on-surface-variant">
                  Dados do atleta
                </h2>

                <Campo
                  id={ID_DO_CAMPO.nome}
                  rotulo="Nome completo"
                  erro={erroDoCampo('nome')}
                >
                  <input
                    id={ID_DO_CAMPO.nome}
                    name="name"
                    type="text"
                    autoComplete="name"
                    value={formulario.nome}
                    aria-invalid={invalido('nome') || undefined}
                    aria-describedby={descricaoDoErro('nome')}
                    disabled={bloqueioDeEdicao}
                    onChange={(evento) =>
                      atualizarFormulario({ nome: evento.target.value })
                    }
                    className={classesDoCampo(invalido('nome'))}
                  />
                </Campo>

                <Campo
                  id={ID_DO_CAMPO.nascimento}
                  rotulo="Data de nascimento"
                  erro={erroDoCampo('nascimento')}
                >
                  <input
                    id={ID_DO_CAMPO.nascimento}
                    name="birth_date"
                    type="date"
                    value={formulario.nascimento}
                    aria-invalid={invalido('nascimento') || undefined}
                    aria-describedby={descricaoDoErro('nascimento')}
                    disabled={bloqueioDeEdicao}
                    onChange={(evento) =>
                      atualizarFormulario({ nascimento: evento.target.value })
                    }
                    className={classesDoCampo(invalido('nascimento'))}
                  />
                </Campo>

                <Campo
                  id={ID_DO_CAMPO.contato}
                  rotulo="Celular / WhatsApp"
                  erro={erroDoCampo('contato')}
                >
                  <input
                    id={ID_DO_CAMPO.contato}
                    name="contact_phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    value={formulario.contato}
                    aria-invalid={invalido('contato') || undefined}
                    aria-describedby={descricaoDoErro('contato')}
                    disabled={bloqueioDeEdicao}
                    onChange={(evento) =>
                      atualizarFormulario({ contato: evento.target.value })
                    }
                    className={classesDoCampo(invalido('contato'))}
                  />
                  <p className="font-body text-body-sm text-on-surface-variant">
                    O número fica disponível para os membros da sua categoria
                    pelo botão de WhatsApp do Clube. Deixe o campo vazio para
                    remover o contato.
                  </p>
                </Campo>

                <Campo
                  id={ID_DO_CAMPO.posicaoPrincipal}
                  rotulo="Posição principal"
                  erro={erroDoCampo('posicaoPrincipal')}
                >
                  <select
                    id={ID_DO_CAMPO.posicaoPrincipal}
                    name="primary_position"
                    value={formulario.posicaoPrincipal}
                    aria-invalid={invalido('posicaoPrincipal') || undefined}
                    aria-describedby={descricaoDoErro('posicaoPrincipal')}
                    disabled={bloqueioDeEdicao}
                    onChange={(evento) =>
                      atualizarFormulario({
                        posicaoPrincipal: evento.target.value,
                      })
                    }
                    className={classesDoCampo(invalido('posicaoPrincipal'))}
                  >
                    <option value="">Escolha uma posição</option>
                    {POSICOES.map((posicao) => (
                      <option key={posicao} value={posicao}>
                        {posicao}
                      </option>
                    ))}
                  </select>
                </Campo>

                <div className="grid grid-cols-2 gap-space-3">
                  <Campo
                    id={ID_DO_CAMPO.posicaoSecundaria}
                    rotulo="Posição secundária"
                    erro={erroDoCampo('posicaoSecundaria')}
                  >
                    <select
                      id={ID_DO_CAMPO.posicaoSecundaria}
                      name="secondary_position"
                      value={formulario.posicaoSecundaria}
                      aria-invalid={
                        invalido('posicaoSecundaria') || undefined
                      }
                      aria-describedby={descricaoDoErro('posicaoSecundaria')}
                      disabled={bloqueioDeEdicao}
                      onChange={(evento) =>
                        atualizarFormulario({
                          posicaoSecundaria: evento.target.value,
                        })
                      }
                      className={classesDoCampo(
                        invalido('posicaoSecundaria'),
                      )}
                    >
                      <option value="">Nenhuma</option>
                      {POSICOES.map((posicao) => (
                        <option key={posicao} value={posicao}>
                          {posicao}
                        </option>
                      ))}
                    </select>
                  </Campo>

                  <Campo
                    id={ID_DO_CAMPO.camisa}
                    rotulo="Camisa"
                    erro={erroDoCampo('camisa')}
                  >
                    <input
                      id={ID_DO_CAMPO.camisa}
                      name="jersey_number"
                      type="number"
                      min={0}
                      max={99}
                      step={1}
                      inputMode="numeric"
                      value={formulario.camisa}
                      aria-invalid={invalido('camisa') || undefined}
                      aria-describedby={descricaoDoErro('camisa')}
                      disabled={bloqueioDeEdicao}
                      onChange={(evento) =>
                        atualizarFormulario({ camisa: evento.target.value })
                      }
                      className={classesDoCampo(invalido('camisa'))}
                    />
                  </Campo>
                </div>
              </section>

              <section
                aria-labelledby="titulo-preferencias"
                className="flex flex-col gap-space-2"
              >
                <h2
                  id="titulo-preferencias"
                  className="font-label text-label-sm uppercase text-on-surface-variant"
                >
                  Preferências de notificação
                </h2>
                <div className="flex flex-col divide-y divide-outline rounded-lg border border-outline bg-surface-container">
                  <label
                    htmlFor={ID_DO_CAMPO.lembreteDeTreino}
                    className="flex min-h-[56px] cursor-pointer items-center justify-between gap-space-3 p-space-4"
                  >
                    <span className="flex flex-col">
                      <span className="font-label text-[14px] font-bold text-on-surface">
                        Lembretes de treino
                      </span>
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Avisos 24h e 5h antes do treino, se você ainda não
                        respondeu.
                      </span>
                    </span>
                    <input
                      id={ID_DO_CAMPO.lembreteDeTreino}
                      name="push_training_reminders"
                      type="checkbox"
                      checked={formulario.lembreteDeTreino}
                      disabled={bloqueioDeEdicao}
                      onChange={(evento) =>
                        atualizarFormulario({
                          lembreteDeTreino: evento.target.checked,
                        })
                      }
                      className="h-5 w-5 shrink-0 cursor-pointer accent-carmim-600 disabled:cursor-not-allowed"
                    />
                  </label>
                  <label
                    htmlFor={ID_DO_CAMPO.ligaECobranca}
                    className="flex min-h-[56px] cursor-pointer items-center justify-between gap-space-3 p-space-4"
                  >
                    <span className="flex flex-col">
                      <span className="font-label text-[14px] font-bold text-on-surface">
                        Liga e cobranças
                      </span>
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Convocações publicadas e cobranças PIX.
                      </span>
                    </span>
                    <input
                      id={ID_DO_CAMPO.ligaECobranca}
                      name="push_league_and_billing"
                      type="checkbox"
                      checked={formulario.ligaECobranca}
                      disabled={bloqueioDeEdicao}
                      onChange={(evento) =>
                        atualizarFormulario({
                          ligaECobranca: evento.target.checked,
                        })
                      }
                      className="h-5 w-5 shrink-0 cursor-pointer accent-carmim-600 disabled:cursor-not-allowed"
                    />
                  </label>
                </div>
                <p className="font-body text-body-sm text-on-surface-variant text-pretty">
                  Estas opções valem para a sua conta. Ativar as notificações
                  neste dispositivo é uma ação separada, no bloco abaixo.
                </p>
              </section>

              {falha?.tipo === 'conflito' && (
                <div className="flex flex-col gap-space-2 rounded-lg border border-carmim-200 bg-carmim-100 p-space-4 text-carmim-800">
                  <p role="alert" className="font-body text-body-lg font-semibold">
                    Este perfil foi alterado em outro dispositivo desde que
                    você abriu a tela. Recarregue os dados antes de salvar
                    novamente.
                  </p>
                  {falhaDaRecuperacao !== null && (
                    <p role="alert" className="font-body text-body-sm font-semibold">
                      {falhaDaRecuperacao}
                    </p>
                  )}
                  <Botao
                    variante="secundario"
                    type="button"
                    icone="refresh"
                    carregando={recuperando}
                    onClick={recarregar}
                    className="rounded"
                  >
                    Recarregar dados
                  </Botao>
                </div>
              )}

              {mensagemGeral !== null && (
                <p
                  role="alert"
                  className="rounded-lg border border-carmim-200 bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                >
                  {mensagemGeral}
                </p>
              )}

              <Botao
                variante="primario"
                type="submit"
                carregando={salvando}
                disabled={recuperando || conflitoPendente}
                className="min-h-[52px] w-full rounded"
              >
                Salvar alterações
              </Botao>
            </form>

            <ControleDePush finalidade="treinos" />

            {/* A referência de A22 usa a saída em carmim claro; o BotaoSair da
                Change 2 mantém o comportamento e os tons avulsos sobrescrevem
                só a aparência. */}
            <BotaoSair className="w-full rounded border-carmim-100! bg-carmim-100! text-carmim-600!" />
          </>
        )}
      </main>
    </div>
  );
}
