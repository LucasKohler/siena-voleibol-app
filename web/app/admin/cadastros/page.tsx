'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { BarraInferior } from '@/components/ui/barra-inferior';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';

// B02 · Fila de cadastros, conforme screens/b02-admin-cadastros/
// AdminCadastros.html e D5/D7. A página cliente lê a fila real em
// GET /api/admin/cadastros?status=pending_approval, de mesma origem e sem
// cache, e o grupo /admin já garantiu que a sessão é de um admin ativo. A API
// continua sendo a autoridade: 401 volta ao login, 403 apresenta o bloqueio
// sem dados e a fila só mostra pendências. As operações de aprovação,
// reclassificação e recusa entram nos pares 12 e 13; aqui os controles de
// revisão apresentam a ficha sem alterar a solicitação.

const FILTRO_DA_FILA = 'pending_approval';

type CadastroDaFila = {
  user_id: string;
  name: string;
  birth_date: string;
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
  category_id: string;
  category_name: string;
  status: string;
  revision: number;
  submitted_at: string;
};

type RespostaDaFila = {
  filter?: string;
  total?: number;
  registrations?: CadastroDaFila[];
};

type AcaoDeRevisao = 'aprovar' | 'alterar' | 'recusar';

type Tela = 'carregando' | 'fila' | 'restrito' | 'sessao' | 'erro';

const CORES_DO_AVATAR = [
  'bg-avatar-roxo text-on-primary',
  'bg-atencao text-on-atencao',
  'bg-avatar-petroleo text-on-primary',
  'bg-carmim-600 text-on-primary',
];

const TITULOS_DA_ACAO: Record<AcaoDeRevisao, string> = {
  aprovar: 'Aprovar cadastro',
  alterar: 'Alterar categoria',
  recusar: 'Recusar cadastro',
};

function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) {
    return '?';
  }
  const primeira = partes[0][0] ?? '';
  const ultima = partes.length > 1 ? (partes[partes.length - 1][0] ?? '') : '';
  return `${primeira}${ultima}`.toUpperCase();
}

function corDoAvatar(nome: string): string {
  const soma = Array.from(nome).reduce((total, letra) => total + letra.codePointAt(0)!, 0);
  return CORES_DO_AVATAR[soma % CORES_DO_AVATAR.length];
}

function idadeEmAnos(nascimento: string): number | null {
  const data = new Date(`${nascimento}T00:00:00Z`);
  if (Number.isNaN(data.getTime())) {
    return null;
  }
  const agora = new Date();
  let idade = agora.getUTCFullYear() - data.getUTCFullYear();
  const aindaNaoFezAniversario =
    agora.getUTCMonth() < data.getUTCMonth() ||
    (agora.getUTCMonth() === data.getUTCMonth() && agora.getUTCDate() < data.getUTCDate());
  if (aindaNaoFezAniversario) {
    idade -= 1;
  }
  return idade >= 0 ? idade : null;
}

function tempoDesdeEnvio(enviadoEm: string): string {
  const instante = new Date(enviadoEm);
  if (Number.isNaN(instante.getTime())) {
    return 'recém-enviado';
  }
  const minutos = Math.max(0, Math.floor((Date.now() - instante.getTime()) / 60000));
  if (minutos < 1) {
    return 'agora';
  }
  if (minutos < 60) {
    return `há ${minutos}min`;
  }
  const horas = Math.floor(minutos / 60);
  if (horas < 24) {
    return `há ${horas}h`;
  }
  const dias = Math.floor(horas / 24);
  return dias === 1 ? 'ontem' : `há ${dias} dias`;
}

function resumoDoAtleta(cadastro: CadastroDaFila): string {
  const posicoes = [cadastro.primary_position, cadastro.secondary_position]
    .filter((posicao): posicao is string => typeof posicao === 'string' && posicao !== '')
    .join(' · ');
  const idade = idadeEmAnos(cadastro.birth_date);
  if (idade === null) {
    return posicoes;
  }
  return posicoes === '' ? `${idade} anos` : `${posicoes} · ${idade} anos`;
}

export default function PaginaAdminCadastros() {
  const router = useRouter();
  const [tela, setTela] = useState<Tela>('carregando');
  const [cadastros, setCadastros] = useState<CadastroDaFila[]>([]);
  const [acao, setAcao] = useState<{
    tipo: AcaoDeRevisao;
    cadastro: CadastroDaFila;
  } | null>(null);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        const resposta = await fetch(
          `/api/admin/cadastros?status=${FILTRO_DA_FILA}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
        if (!ativo) {
          return;
        }

        // Sessão recusada: nenhum dado de conta é renderizado e o admin
        // volta ao login para autenticar de novo.
        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        // Sessão válida sem permissão: a tela apresenta o bloqueio sem
        // exibir a fila nem sugerir que há uma sessão administrativa.
        if (resposta.status === 403) {
          setTela('restrito');
          return;
        }
        if (!resposta.ok) {
          setTela('erro');
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as
          | RespostaDaFila
          | null;
        if (!ativo) {
          return;
        }
        if (dados === null || !Array.isArray(dados.registrations)) {
          setTela('erro');
          return;
        }

        setCadastros(dados.registrations);
        setTela('fila');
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
    // A releitura só acontece pelo botão "Tentar novamente"; o router não
    // entra nas dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa]);

  function tentarNovamente() {
    setCadastros([]);
    setTela('carregando');
    setTentativa((valor) => valor + 1);
  }

  function abrirRevisao(tipo: AcaoDeRevisao, cadastro: CadastroDaFila) {
    setAcao({ tipo, cadastro });
  }

  function fecharRevisao() {
    setAcao(null);
  }

  const pendentes = cadastros.length;

  return (
    <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 pt-space-5 pb-space-5 flex flex-col gap-space-4 bg-surface">
      <header className="flex flex-col gap-space-1">
        <span className="font-label text-label-sm uppercase text-carmim-600">
          Gestão · Atletas
        </span>
        <h1 className="font-headline text-headline-lg text-on-surface">
          Cadastros
        </h1>
      </header>

      {tela === 'carregando' && (
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando os cadastros…
        </p>
      )}

      {tela === 'restrito' && (
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Acesso restrito à administração
            </h2>
          </div>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Esta área é reservada aos administradores ativos do clube. A sua
            sessão não tem permissão para revisar cadastros.
          </p>
          <Link
            href="/"
            className="siena-press min-h-[44px] inline-flex items-center font-label text-label-lg text-carmim-600"
          >
            Voltar à entrada
          </Link>
        </Card>
      )}

      {tela === 'sessao' && (
        <Card className="flex flex-col gap-space-3">
          <h2 className="font-title text-title-lg text-on-surface">
            Sua sessão expirou
          </h2>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Entre novamente para revisar os cadastros do clube.
          </p>
          <Link
            href="/login"
            className="siena-press min-h-[44px] inline-flex items-center font-label text-label-lg text-carmim-600"
          >
            Entrar
          </Link>
        </Card>
      )}

      {tela === 'erro' && (
        <Card className="flex flex-col gap-space-3">
          <h2 className="font-title text-title-lg text-on-surface">
            Não foi possível carregar os cadastros
          </h2>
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

      {tela === 'fila' && (
        <>
          <h2
            id="pending-title"
            className="font-title text-title-lg text-on-surface tabular-nums"
          >
            {pendentes === 0
              ? 'Nenhum cadastro aguardando aprovação'
              : `${pendentes} aguardando aprovação`}
          </h2>

          {pendentes === 0 ? (
            <Card className="flex flex-col items-center gap-space-3 text-center">
              <div className="w-14 h-14 rounded-full bg-sucesso-suave flex items-center justify-center">
                <Icone nome="check" className="text-[26px] text-sucesso" />
              </div>
              <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                Todos os cadastros enviados já foram revisados. Quando um novo
                atleta concluir o cadastro, ele aparece nesta fila.
              </p>
            </Card>
          ) : (
            <div
              className="flex flex-col gap-space-3"
              aria-labelledby="pending-title"
            >
              {cadastros.map((cadastro) => (
                <article
                  key={cadastro.user_id}
                  className="siena-fade-slide rounded-lg bg-surface-container border border-outline p-space-4 flex flex-col gap-space-3"
                >
                  <div className="flex items-center justify-between gap-space-3">
                    <div className="flex items-center gap-space-3 min-w-0">
                      <div
                        aria-hidden="true"
                        className={`w-12 h-12 rounded-full flex items-center justify-center font-label text-label-lg shrink-0 ${corDoAvatar(cadastro.name)}`}
                      >
                        {iniciais(cadastro.name)}
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="font-title text-[16px] text-on-surface truncate">
                          {cadastro.name}
                        </span>
                        <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                          {resumoDoAtleta(cadastro)}
                        </span>
                      </div>
                    </div>
                    <span className="font-body text-[12px] text-on-surface-variant shrink-0">
                      {tempoDesdeEnvio(cadastro.submitted_at)}
                    </span>
                  </div>

                  <div className="rounded-DEFAULT bg-surface-container-low px-space-3 py-space-2 flex items-center justify-between gap-space-2">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Declarou:{' '}
                      <strong className="text-on-surface">
                        {cadastro.category_name}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => abrirRevisao('alterar', cadastro)}
                      className="siena-press min-h-[44px] px-space-2 font-label text-label-lg text-carmim-600"
                    >
                      Alterar
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-space-3">
                    <button
                      type="button"
                      onClick={() => abrirRevisao('recusar', cadastro)}
                      className="siena-press min-h-[44px] rounded-DEFAULT bg-surface-container border border-outline font-label text-label-lg text-on-surface"
                    >
                      Recusar
                    </button>
                    <button
                      type="button"
                      onClick={() => abrirRevisao('aprovar', cadastro)}
                      className="siena-press min-h-[44px] rounded-DEFAULT bg-sucesso text-on-sucesso flex items-center justify-center gap-1.5 font-label text-label-lg"
                    >
                      <Icone nome="check" className="text-[18px]" />
                      Aprovar
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}

      <BottomSheet
        aberto={acao !== null}
        titulo={acao === null ? 'Revisão do cadastro' : TITULOS_DA_ACAO[acao.tipo]}
        aoFechar={fecharRevisao}
      >
        {acao !== null && (
          <>
            <div className="flex flex-col gap-space-2 rounded-DEFAULT bg-surface-container-low px-space-3 py-space-3">
              <span className="font-title text-[16px] text-on-surface">
                {acao.cadastro.name}
              </span>
              <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                {resumoDoAtleta(acao.cadastro)}
              </span>
              {acao.cadastro.jersey_number !== null && (
                <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                  Camisa {acao.cadastro.jersey_number}
                </span>
              )}
              <span className="font-body text-body-sm text-on-surface-variant">
                Declarou:{' '}
                <strong className="text-on-surface">
                  {acao.cadastro.category_name}
                </strong>
              </span>
              <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                Revisão {acao.cadastro.revision}
              </span>
            </div>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              As ações de aprovação, alteração de categoria e recusa serão
              habilitadas com as decisões de revisão. Nenhuma solicitação é
              alterada nesta etapa.
            </p>
            <Botao
              variante="secundario"
              type="button"
              onClick={fecharRevisao}
              className="w-full rounded"
            >
              Fechar
            </Botao>
          </>
        )}
      </BottomSheet>

      <BarraInferior variante="admin" />
    </main>
  );
}
