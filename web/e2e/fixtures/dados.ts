// Massa sintetica E2E espelhada para os casos (tarefa 1.2).
//
// Esta e a metade TypeScript da semente: `seed.sql` grava estes mesmos
// identificadores no banco descartavel e `manifesto-objetos.json` sobe os
// objetos correspondentes ao bucket privado. A verificacao
// (verificacao.spec.ts) cruza os tres: se um dos lados divergir, o caso
// falha em vez de passar sobre dado errado. Senhas aqui sao sinteticas de
// contas descartaveis em dominio .invalid, criadas por execucao no banco
// efemero do runner; a do admin principal NAO esta aqui — ela e gerada por
// execucao e chega aos casos por SIENA_E2E_ADMIN_* (como no smoke da 1.1).

export const SENHA_ATLETA_E2E = 'E2eAtleta!2026';

export const CATEGORIAS = ['masc_comp', 'masc_base', 'fem_comp', 'fem_base'] as const;
export type CategoriaId = (typeof CATEGORIAS)[number];

/**
 * Categoria fixture sem nenhum atleta (seed.sql): existe so para o caso
 * genuino de treino sem elegiveis. Nao faz parte das quatro oficiais, que
 * seguem populadas; catalogo e painel a incluem como linha zerada.
 */
export const CATEGORIA_SEM_ELEGIVEIS = 'e2e_sem_elegiveis' as const;

export type PapelSeed = 'admin' | 'coach' | 'athlete';

export interface ContaSeed {
  chave: string;
  identificador: string;
  senha: string;
  papel: PapelSeed;
  status: 'active' | 'pending_approval' | 'rejected';
  categoria?: CategoriaId;
  id: string;
}

const id = (sufixo: string) => `e2000000-0000-4000-8000-000000000${sufixo}`;

export const CONTAS: Record<string, ContaSeed> = {
  admin2: {
    chave: 'admin2',
    identificador: 'admin2.e2e@siena.invalid',
    senha: 'E2eAdmin2!2026',
    papel: 'admin',
    status: 'active',
    id: id('101'),
  },
  adminInativo: {
    chave: 'adminInativo',
    identificador: 'admin.inativo.e2e@siena.invalid',
    senha: 'E2eInativo!2026',
    papel: 'admin',
    status: 'pending_approval',
    id: id('102'),
  },
  coach: {
    chave: 'coach',
    identificador: 'coach.e2e@siena.invalid',
    senha: 'E2eCoach!2026',
    papel: 'coach',
    status: 'active',
    id: id('103'),
  },
  mascCompTitular: {
    chave: 'mascCompTitular',
    identificador: 'masc.comp.titular@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'active',
    categoria: 'masc_comp',
    id: id('111'),
  },
  mascCompSegundo: {
    chave: 'mascCompSegundo',
    identificador: 'masc.comp.segundo@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'active',
    categoria: 'masc_comp',
    id: id('112'),
  },
  mascCompTelefone: {
    chave: 'mascCompTelefone',
    identificador: '+5551999990113',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'active',
    categoria: 'masc_comp',
    id: id('113'),
  },
  mascCompPendente: {
    chave: 'mascCompPendente',
    identificador: 'masc.comp.pendente@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'pending_approval',
    categoria: 'masc_comp',
    id: id('114'),
  },
  mascCompRecusado: {
    chave: 'mascCompRecusado',
    identificador: 'masc.comp.recusado@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'rejected',
    categoria: 'masc_comp',
    id: id('115'),
  },
  mascBaseTitular: {
    chave: 'mascBaseTitular',
    identificador: 'masc.base.titular@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'active',
    categoria: 'masc_base',
    id: id('121'),
  },
  mascBaseSegundo: {
    chave: 'mascBaseSegundo',
    identificador: 'masc.base.segundo@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'active',
    categoria: 'masc_base',
    id: id('122'),
  },
  mascBasePendente: {
    chave: 'mascBasePendente',
    identificador: 'masc.base.pendente@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'pending_approval',
    categoria: 'masc_base',
    id: id('123'),
  },
  mascBaseRecusado: {
    chave: 'mascBaseRecusado',
    identificador: 'masc.base.recusado@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'rejected',
    categoria: 'masc_base',
    id: id('124'),
  },
  femCompTitular: {
    chave: 'femCompTitular',
    identificador: 'fem.comp.titular@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'active',
    categoria: 'fem_comp',
    id: id('131'),
  },
  femCompSegunda: {
    chave: 'femCompSegunda',
    identificador: 'fem.comp.segunda@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'active',
    categoria: 'fem_comp',
    id: id('132'),
  },
  femCompPendente: {
    chave: 'femCompPendente',
    identificador: 'fem.comp.pendente@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'pending_approval',
    categoria: 'fem_comp',
    id: id('133'),
  },
  femCompRecusado: {
    chave: 'femCompRecusado',
    identificador: 'fem.comp.recusado@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'rejected',
    categoria: 'fem_comp',
    id: id('134'),
  },
  femBaseTitular: {
    chave: 'femBaseTitular',
    identificador: 'fem.base.titular@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'active',
    categoria: 'fem_base',
    id: id('141'),
  },
  femBaseSegundoTelefone: {
    chave: 'femBaseSegundoTelefone',
    identificador: '+5551999990142',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'active',
    categoria: 'fem_base',
    id: id('142'),
  },
  femBasePendente: {
    chave: 'femBasePendente',
    identificador: 'fem.base.pendente@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'pending_approval',
    categoria: 'fem_base',
    id: id('143'),
  },
  femBaseRecusado: {
    chave: 'femBaseRecusado',
    identificador: 'fem.base.recusado@siena.invalid',
    senha: SENHA_ATLETA_E2E,
    papel: 'athlete',
    status: 'rejected',
    categoria: 'fem_base',
    id: id('144'),
  },
};

/** Conta Google-only da massa: ficha ativa sem senha local (seed.sql). */
export const CONTA_GOOGLE_MASC_COMP = {
  id: id('116'),
  chave: 'mascCompGoogle',
  nome: 'Google Masc Comp',
} as const;

/** Painel B01 esperado a partir da massa: ativos e pendentes por categoria. */
export const PAINEL_ESPERADO: Record<
  CategoriaId,
  { ativos: number; pendentes: number; comprovantesEmAnalise: number }
> = {
  masc_comp: { ativos: 4, pendentes: 1, comprovantesEmAnalise: 1 },
  masc_base: { ativos: 2, pendentes: 1, comprovantesEmAnalise: 0 },
  fem_comp: { ativos: 2, pendentes: 1, comprovantesEmAnalise: 2 },
  fem_base: { ativos: 2, pendentes: 1, comprovantesEmAnalise: 0 },
};

/** Treino de distribuicao conhecida (seed.sql): 4 ativos de masc_comp. */
export const TREINO_DISTRIBUICAO = {
  passadoId: id('401'),
  distribuicaoId: id('402'),
  serieId: 'e2000000-0000-4000-8000-0000000004f1',
  serieIds: [id('403'), id('404')],
  totais: { going: 1, absent: 2, pending: 1, total: 4 },
};

/** Treino sem elegiveis (seed.sql 406): sessao na categoria fixture vazia. */
export const TREINO_SEM_ELEGIVEIS = { id: id('406') };

/** Etapas por estado do ciclo (seed.sql). */
export const ETAPAS = {
  abertaMascComp: id('501'),
  fechadaMascComp: id('502'),
  publicadaFemComp: id('503'),
  canceladaFemBase: id('504'),
};

/** Eventos da agenda: geral, por categoria, serie, editados, cancelado e virada de mes. */
export const EVENTOS = {
  geral: id('601'),
  jogoMascComp: id('602'),
  geralEditado: id('604'),
  canceladoFemBase: id('605'),
  viradaDeMes: id('606'),
  serieSeletiva: [id('611'), id('612'), id('613')],
};

export interface CobrancaSeed {
  id: string;
  titulo: string;
  valorCentavos: string;
  status: string;
  atletaChave: string;
  envios: Array<{ id: string; arquivo: 'pdf' | 'png' | 'jpg'; revisao: string | null }>;
}

export const COBRANCAS: CobrancaSeed[] = [
  { id: id('201'), titulo: 'Mensalidade E2E', valorCentavos: '15000', status: 'open', atletaChave: 'mascCompTitular', envios: [] },
  { id: id('202'), titulo: 'Mensalidade E2E Atrasada', valorCentavos: '12000', status: 'overdue', atletaChave: 'mascCompSegundo', envios: [] },
  {
    id: id('203'),
    titulo: 'Mensalidade E2E em Analise',
    valorCentavos: '15000',
    status: 'receipt_under_review',
    atletaChave: 'mascCompTitular',
    envios: [{ id: id('301'), arquivo: 'pdf', revisao: null }],
  },
  {
    id: id('204'),
    titulo: 'Mensalidade E2E Paga',
    valorCentavos: '9000',
    status: 'paid',
    atletaChave: 'mascCompTelefone',
    envios: [{ id: id('302'), arquivo: 'png', revisao: 'confirmed' }],
  },
  {
    id: id('205'),
    titulo: 'Mensalidade E2E em Analise Fem',
    valorCentavos: '20000',
    status: 'receipt_under_review',
    atletaChave: 'femCompTitular',
    envios: [{ id: id('303'), arquivo: 'jpg', revisao: null }],
  },
  {
    id: id('206'),
    titulo: 'Mensalidade E2E Reenviada Fem',
    valorCentavos: '20000',
    status: 'receipt_under_review',
    atletaChave: 'femCompTitular',
    envios: [
      { id: id('304'), arquivo: 'png', revisao: 'rejected' },
      { id: id('305'), arquivo: 'pdf', revisao: null },
    ],
  },
  { id: id('207'), titulo: 'Mensalidade E2E Cancelada', valorCentavos: '8000', status: 'cancelled', atletaChave: 'femBaseTitular', envios: [] },
  { id: id('208'), titulo: 'Taxa E2E Sem Arquivo', valorCentavos: '5000', status: 'open', atletaChave: 'femCompSegunda', envios: [] },
];

/** Chave do objeto no bucket privado, no formato do servidor (cobrancas/<cobranca>/<envio>.<ext>). */
export function chaveDoObjeto(cobrancaId: string, envioId: string, arquivo: 'pdf' | 'png' | 'jpg'): string {
  return `cobrancas/${cobrancaId}/${envioId}.${arquivo}`;
}

/** PIX sintetico gravado pela seed quando a execucao nao pede a variante sem configuracao. */
export const PIX_SINTETICO =
  '00020126580014BR.GOV.BCB.PIX0136e2e00000000-0000-4000-8000-0000000000005204000053039865802BR5914SIENA E2E TESTE6009SAO PAULO62290525E2E0000000000006304BEEF';
