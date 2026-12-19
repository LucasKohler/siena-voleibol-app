'use client';

import { useState } from 'react';
import { BarraInferior } from '@/components/ui/barra-inferior';
import { Botao, type VarianteBotao } from '@/components/ui/botao';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { CampoDataBR, CampoHoraBR } from '@/components/ui/campo-data-hora';
import { Card } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';

const VARIANTES_BOTAO: VarianteBotao[] = ['primario', 'secundario', 'fantasma'];

const ROTAS_DO_ATLETA = [
  '/inicio',
  '/agenda',
  '/treino',
  '/convocacoes',
  '/cobrancas',
];

const ROTAS_DO_ADMIN = [
  '/admin',
  '/admin/agenda',
  '/admin/treinos',
  '/admin/convocacoes',
  '/admin/financeiro',
];

export function CatalogoCliente() {
  const { mostrar } = useToast();
  const [sheetAberto, setSheetAberto] = useState(false);
  const [data, setData] = useState('');
  const [hora, setHora] = useState('');

  return (
    <div className="min-h-dvh flex flex-col">
      <main className="flex flex-col gap-space-6 px-space-4 py-space-6 pb-space-8">
        <h1 className="font-headline text-headline-lg text-on-surface">Catálogo de componentes</h1>

        <section className="flex flex-col gap-space-3">
          <h2 className="font-headline text-headline-md text-on-surface">Botões</h2>
          {VARIANTES_BOTAO.map((variante) => (
            <div key={variante} className="flex flex-col gap-space-2">
              <p className="font-label text-label-sm uppercase text-on-surface-variant">{variante}</p>
              <div className="flex flex-wrap gap-space-2">
                <Botao variante={variante}>Normal</Botao>
                <Botao variante={variante} formato="pilula">
                  Pílula
                </Botao>
                <Botao variante={variante} disabled>
                  Desabilitado
                </Botao>
                <Botao variante={variante} carregando>
                  Carregando
                </Botao>
              </div>
            </div>
          ))}
        </section>

        <section className="flex flex-col gap-space-3">
          <h2 className="font-headline text-headline-md text-on-surface">Campos de data e hora</h2>
          <CampoDataBR
            id="catalogo-data"
            label="Data"
            valor={data}
            aoMudar={setData}
          />
          <CampoHoraBR
            id="catalogo-hora"
            label="Hora"
            valor={hora}
            aoMudar={setHora}
          />
        </section>

        <section className="flex flex-col gap-space-3">
          <h2 className="font-headline text-headline-md text-on-surface">Cards</h2>
          <Card>
            <p className="font-title text-title-lg text-on-surface">Próximo treino</p>
            <p className="font-body text-body-lg text-on-surface-variant">
              Terça, 19h · Ginásio do Siena
            </p>
          </Card>
          <Card variante="destaque">
            <p className="font-title text-title-lg text-on-secondary">Mensalidade em aberto</p>
            <p className="font-body text-body-lg text-on-secondary/80">Vence em 10/12 · R$ 120,00</p>
          </Card>
        </section>

        <section className="flex flex-col gap-space-3">
          <h2 className="font-headline text-headline-md text-on-surface">Sheet e toast</h2>
          <div className="flex flex-wrap gap-space-2">
            <Botao variante="primario" icone="qr_code" onClick={() => setSheetAberto(true)}>
              Pagar com PIX
            </Botao>
            <Botao
              variante="secundario"
              icone="check_circle"
              onClick={() =>
                mostrar({
                  mensagem: 'Presença confirmada',
                  acao: { rotulo: 'Alterar', aoAcionar: () => setSheetAberto(true) },
                })
              }
            >
              Disparar toast
            </Botao>
          </div>
        </section>

        <section className="flex flex-col gap-space-3">
          <h2 className="font-headline text-headline-md text-on-surface">Barras inferiores</h2>
          <div className="flex flex-col gap-space-2">
            <p className="font-label text-label-sm uppercase text-on-surface-variant">Atleta</p>
            <BarraInferior
              variante="atleta"
              modulosDisponiveis={ROTAS_DO_ATLETA}
              pendencias={{ '/cobrancas': true }}
            />
          </div>
          <div className="flex flex-col gap-space-2">
            <p className="font-label text-label-sm uppercase text-on-surface-variant">Admin</p>
            <BarraInferior
              variante="admin"
              modulosDisponiveis={ROTAS_DO_ADMIN}
              pendencias={{ '/admin/financeiro': true }}
            />
          </div>
        </section>
      </main>

      <BottomSheet
        aberto={sheetAberto}
        titulo="Pagar com PIX"
        aoFechar={() => setSheetAberto(false)}
      >
        <p className="font-body text-body-lg text-on-surface-variant">
          Mensalidade de dezembro · R$ 120,00
        </p>
        <Botao variante="primario" onClick={() => setSheetAberto(false)}>
          Copiar código PIX
        </Botao>
      </BottomSheet>
    </div>
  );
}
