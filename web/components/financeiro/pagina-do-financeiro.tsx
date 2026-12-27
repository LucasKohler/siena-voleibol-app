'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCategoriaDoAdmin } from '../admin/categoria-compartilhada';
import { useAdminId } from '../admin/contexto-admin';
import { lerLinhasDoPainel, type LinhaDoPainel } from '../admin/painel-api';
import { SeletorDeCategoria } from '../admin/seletor-de-categoria';
import { formatarMoeda } from '../inicio/formato';
import { SinoDeNotificacoes } from '../notificacoes/sino-de-notificacoes';
import { useContagemDeNaoLidas } from '../notificacoes/use-contagem-de-nao-lidas';
import { Botao } from '../ui/botao';
import { Card } from '../ui/card';
import { Icone } from '../ui/icone';
import {
  buscarResumoMensalDaCategoria,
  type ResumoMensalDoAdmin,
} from './cobrancas-api';
import { ConfiguracaoDoPix } from './configuracao-do-pix';
import { RevisaoDeComprovantes } from './revisao-de-comprovantes';

// B06 · Financeiro (change financeiro-pix, D1/D2/D4/D5; tarefa 3.1):
// composição da tela do admin com os controles já existentes. A
// configuração do PIX global do clube (ConfiguracaoDoPix) é mantida como
// estava; a fila de comprovantes em análise (RevisaoDeComprovantes) é
// montada ao lado dela, recortada pela categoria compartilhada com B01,
// B02 e B03. O catálogo de categorias e as contagens vêm de
// GET /api/admin/painel, como no painel; a API revalida sessão, papel e
// escopo financeiro a cada leitura e decisão, então o seletor é só o
// recorte de trabalho — trocar de categoria recarrega a fila da nova
// (o componente da revisão descarta a anterior) e confirmar ou recusar
// atualiza a fila exibida pelo próprio componente. Depois de decidir
// (inclusive num conflito que recarrega a fila) a revisão avisa por
// aoAtualizarContagem e esta tela relê o painel em segundo plano: as
// contagens do seletor são revalidadas sem tirar a fila nem a
// configuração do PIX da tela e sem apagar o estado delas durante a
// releitura. A configuração do PIX e o atalho para B07 só são montados
// com o painel autorizado (tela pronta); numa releitura em segundo
// plano, 401/403 continuam valendo como sessão/restrito, mas uma falha
// transitória mantém o painel já exibido em vez de derrubar a tela. O
// destino "Nova cobrança" leva a B07 na mesma categoria compartilhada.
type Tela = 'carregando' | 'pronto' | 'restrito' | 'sessao' | 'erro';

type ResumoDaCategoria = {
  categoria: string;
  resumo: ResumoMensalDoAdmin;
};

export function PaginaDoFinanceiro() {
  const naoLidas = useContagemDeNaoLidas();
  const router = useRouter();
  const adminId = useAdminId();
  const [tela, setTela] = useState<Tela>('carregando');
  const [linhas, setLinhas] = useState<LinhaDoPainel[]>([]);
  const [tentativa, setTentativa] = useState(0);
  const [resumoDaCategoria, setResumoDaCategoria] =
    useState<ResumoDaCategoria | null>(null);
  // Releitura em curso pedida pela revisão de comprovantes: ela não
  // volta à tela de carregamento nem limpa as linhas exibidas — só a
  // retentativa explícita a partir do erro faz isso.
  const releituraEmSegundoPlanoRef = useRef(false);
  // Sequência das consultas do painel: só a mais recente pode aplicar a
  // resposta. Uma releitura antiga que chega depois de outra (decisão
  // seguinte, troca de categoria) é ignorada em vez de ressuscitar
  // contagens já superadas.
  const consultaDoPainelRef = useRef(0);

  const aoAtualizarContagem = useCallback(() => {
    releituraEmSegundoPlanoRef.current = true;
    setTentativa((valor) => valor + 1);
  }, []);

  useEffect(() => {
    let ativo = true;
    // A flag fica ligada até a retentativa explícita desligá-la: ela só
    // muda a consequência de uma falha transitória (manter o painel
    // exibido), nunca o caminho de sucesso ou das guardas 401/403.
    const emSegundoPlano = releituraEmSegundoPlanoRef.current;
    const consultaAtual = ++consultaDoPainelRef.current;
    const ehConsultaAtual = () =>
      ativo && consultaDoPainelRef.current === consultaAtual;

    async function carregarPainel() {
      try {
        const resposta = await fetch('/api/admin/painel', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ehConsultaAtual()) {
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
        if (!resposta.ok) {
          if (!emSegundoPlano) {
            setTela('erro');
          }
          return;
        }
        const dados = (await resposta.json().catch(() => null)) as unknown;
        if (!ehConsultaAtual()) {
          return;
        }
        const lidas = lerLinhasDoPainel(dados);
        if (lidas === null) {
          if (!emSegundoPlano) {
            setTela('erro');
          }
          return;
        }
        setLinhas(lidas);
        setTela('pronto');
      } catch {
        if (ehConsultaAtual() && !emSegundoPlano) {
          setTela('erro');
        }
      }
    }

    void carregarPainel();
    return () => {
      ativo = false;
    };
    // A consulta é refeita pela retentativa e pela revalidação das
    // contagens; o router não entra nas dependências para não repetir
    // a leitura a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa]);

  const categorias = useMemo(
    () => linhas.map((linha) => ({ id: linha.id, nome: linha.nome })),
    [linhas],
  );
  const { categoriaId, selecionar } = useCategoriaDoAdmin({
    adminId,
    categorias,
  });
  const idSelecionada = categoriaId ?? categorias[0]?.id ?? null;
  const nomeDaCategoriaSelecionada =
    linhas.find((linha) => linha.id === idSelecionada)?.nome ?? null;
  const categoriasComContagem = useMemo(
    () =>
      linhas.map((linha) => ({
        id: linha.id,
        nome: linha.nome,
        atletasAtivos: linha.atletasAtivos,
        pendentes: linha.pendingTotal,
      })),
    [linhas],
  );

  useEffect(() => {
    if (tela !== 'pronto' || idSelecionada === null) {
      return;
    }
    let ativo = true;
    const categoria = idSelecionada;
    async function carregarResumo() {
      const resumo = await buscarResumoMensalDaCategoria(categoria);
      if (!ativo) {
        return;
      }
      setResumoDaCategoria(resumo === null ? null : { categoria, resumo });
    }
    void carregarResumo();
    return () => {
      ativo = false;
    };
  }, [tela, idSelecionada, tentativa]);

  return (
    <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
      <main className="siena-stagger flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-24">
        <header className="flex items-center justify-between gap-space-3">
          <div className="flex min-w-0 flex-col">
            <span className="font-label text-label-sm uppercase text-carmim-600">
              Gestão
            </span>
            <h1 className="font-headline text-headline-lg text-on-surface">
              Financeiro
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-space-2">
            <div
              aria-hidden="true"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-noite text-on-secondary"
            >
              <Icone nome="admin_panel_settings" className="text-[22px]" />
            </div>
            <SinoDeNotificacoes
              href="/admin/notificacoes"
              naoLidas={naoLidas}
            />
          </div>
        </header>

        {tela === 'carregando' && (
          <p
            role="status"
            className="font-body text-body-lg text-on-surface-variant"
          >
            Carregando as categorias…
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
              Esta área é reservada aos administradores ativos do clube, e a
              sua sessão não pode consultar o financeiro por categoria.
            </p>
          </Card>
        )}

        {tela === 'sessao' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Entre novamente para administrar o financeiro do clube.
            </p>
          </Card>
        )}

        {tela === 'erro' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg">
              Não foi possível carregar as categorias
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
              onClick={() => {
                releituraEmSegundoPlanoRef.current = false;
                setTela('carregando');
                setTentativa((valor) => valor + 1);
              }}
              className="rounded-md"
            >
              Tentar novamente
            </Botao>
          </Card>
        )}

        {tela === 'pronto' && idSelecionada !== null && (
          <SeletorDeCategoria
            categorias={categoriasComContagem}
            selecionada={idSelecionada}
            aoSelecionar={(id) => {
              if (id === idSelecionada) {
                return;
              }
              setResumoDaCategoria(null);
              selecionar(id);
            }}
          />
        )}

        {tela === 'pronto' &&
          idSelecionada !== null &&
          resumoDaCategoria !== null &&
          resumoDaCategoria.categoria === idSelecionada && (
            <section
              aria-label="Resumo mensal"
              className="flex flex-col gap-space-3 rounded-xl bg-noite p-space-5 text-on-primary"
            >
              <span className="font-body text-body-sm text-pedra-300">
                {nomeDaCategoriaSelecionada ?? 'Categoria'} · Resumo do mês
              </span>
              <div className="flex items-end justify-between gap-space-3">
                <div className="flex flex-col">
                  <span className="font-body text-body-sm text-pedra-300">
                    Recebido
                  </span>
                  <span className="font-display text-display-lg-mobile text-on-primary tabular-nums">
                    {formatarMoeda(resumoDaCategoria.resumo.recebidoCentavos)}
                  </span>
                </div>
                <div className="flex flex-col text-right">
                  <span className="font-body text-body-sm text-pedra-300">
                    Em aberto
                  </span>
                  <span className="font-headline text-headline-md text-carmim-200 tabular-nums">
                    {formatarMoeda(resumoDaCategoria.resumo.emAbertoCentavos)}
                  </span>
                </div>
              </div>
              <div className="flex items-center justify-between gap-space-3 rounded-lg bg-on-primary/10 px-space-3 py-space-2">
                <span className="font-body text-body-sm text-pedra-300">
                  Pendentes de revisão
                </span>
                <span className="font-title text-title-lg text-on-primary tabular-nums">
                  {resumoDaCategoria.resumo.pendentesRevisaoQuantidade}
                </span>
              </div>
            </section>
          )}

        {tela === 'pronto' && <ConfiguracaoDoPix />}

        {tela === 'pronto' && idSelecionada !== null && (
          <RevisaoDeComprovantes
            categoria={idSelecionada}
            aoAtualizarContagem={aoAtualizarContagem}
          />
        )}

        {tela === 'pronto' && (
          <Link
            href="/admin/financeiro/nova-cobranca"
            className="siena-press flex min-h-[52px] w-full items-center justify-center gap-space-2 rounded-md bg-carmim-600 px-space-4 font-label text-label-lg text-on-primary"
          >
            <Icone nome="add" className="text-[18px]" />
            Nova cobrança
          </Link>
        )}
      </main>
    </div>
  );
}
