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
import { NovaCobranca } from './nova-cobranca';

// B07 · Nova cobrança (change financeiro-pix, D1; tarefa 3.1): montagem
// da tela de criação sobre o formulário NovaCobranca. O catálogo de
// categorias e a contagem de atletas ativos vêm de GET /api/admin/painel
// e a categoria é a compartilhada com B01/B02/B03/B06 — trocar o seletor
// troca o recorte do formulário (que limpa a seleção e relê os
// destinatários) sem remontar a tela. A API revalida sessão, papel e
// escopo financeiro da categoria no lote; o seletor é só o recorte de
// trabalho. Publicar com sucesso volta a B06, onde a fila e o PIX
// configurado são conferidos.
type Tela = 'carregando' | 'pronto' | 'restrito' | 'sessao' | 'erro';

export function PaginaDaNovaCobranca() {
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
  const selecionada =
    linhas.find((linha) => linha.id === idSelecionada) ?? null;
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
      <main className="siena-fade-slide flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-24">
        <header className="flex items-center justify-between">
          <Link
            href="/admin/financeiro"
            aria-label="Voltar para o financeiro"
            className="siena-press flex h-11 w-11 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
          >
            <Icone nome="close" className="text-[20px]" />
          </Link>
          <h1 className="font-title text-title-lg text-on-surface">
            Nova cobrança
          </h1>
          <div className="w-11" aria-hidden="true" />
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
              sua sessão não pode publicar cobranças por categoria.
            </p>
          </Card>
        )}

        {tela === 'sessao' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Entre novamente para publicar cobranças do clube.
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
              className="rounded-md"
            >
              Tentar novamente
            </Botao>
          </Card>
        )}

        {tela === 'pronto' && selecionada !== null && (
          <>
            <SeletorDeCategoria
              categorias={categoriasComContagem}
              selecionada={selecionada.id}
              aoSelecionar={selecionar}
            />
            <NovaCobranca
              categoria={selecionada.id}
              nomeDaCategoria={selecionada.nome}
              atletasAtivos={selecionada.atletasAtivos}
              aoConcluir={() => router.push('/admin/financeiro')}
            />
          </>
        )}
      </main>
    </div>
  );
}
