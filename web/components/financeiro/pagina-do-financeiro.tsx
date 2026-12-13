'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useCategoriaDoAdmin } from '../admin/categoria-compartilhada';
import { useAdminId } from '../admin/contexto-admin';
import { lerLinhasDoPainel, type LinhaDoPainel } from '../admin/painel-api';
import { SeletorDeCategoria } from '../admin/seletor-de-categoria';
import { Botao } from '../ui/botao';
import { Card } from '../ui/card';
import { Icone } from '../ui/icone';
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
// atualiza a fila exibida pelo próprio componente. O destino "Nova
// cobrança" leva a B07 na mesma categoria compartilhada.
type Tela = 'carregando' | 'pronto' | 'restrito' | 'sessao' | 'erro';

export function PaginaDoFinanceiro() {
  const router = useRouter();
  const adminId = useAdminId();
  const [tela, setTela] = useState<Tela>('carregando');
  const [linhas, setLinhas] = useState<LinhaDoPainel[]>([]);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let ativo = true;

    async function carregarPainel() {
      try {
        const resposta = await fetch('/api/admin/painel', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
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
        if (!resposta.ok) {
          setTela('erro');
          return;
        }
        const dados = (await resposta.json().catch(() => null)) as unknown;
        if (!ativo) {
          return;
        }
        const lidas = lerLinhasDoPainel(dados);
        if (lidas === null) {
          setTela('erro');
          return;
        }
        setLinhas(lidas);
        setTela('pronto');
      } catch {
        if (ativo) {
          setTela('erro');
        }
      }
    }

    void carregarPainel();
    return () => {
      ativo = false;
    };
    // A consulta é refeita pela retentativa; o router não entra nas
    // dependências para não repetir a leitura a cada render.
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

  return (
    <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
      <main className="flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
        <header className="flex flex-col gap-space-1">
          <span className="font-label text-label-sm uppercase text-carmim-600">
            Gestão
          </span>
          <h1 className="font-headline text-headline-lg text-on-surface">
            Financeiro
          </h1>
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
                setTela('carregando');
                setTentativa((valor) => valor + 1);
              }}
              className="rounded"
            >
              Tentar novamente
            </Botao>
          </Card>
        )}

        {tela === 'pronto' && idSelecionada !== null && (
          <SeletorDeCategoria
            categorias={categoriasComContagem}
            selecionada={idSelecionada}
            aoSelecionar={selecionar}
          />
        )}

        <ConfiguracaoDoPix />

        {tela === 'pronto' && idSelecionada !== null && (
          <RevisaoDeComprovantes categoria={idSelecionada} />
        )}

        <Link
          href="/admin/financeiro/nova-cobranca"
          className="siena-press flex min-h-[52px] w-full items-center justify-center gap-space-2 rounded bg-carmim-600 px-space-4 font-label text-label-lg text-on-primary"
        >
          <Icone nome="add" className="text-[18px]" />
          Nova cobrança
        </Link>
      </main>
    </div>
  );
}
