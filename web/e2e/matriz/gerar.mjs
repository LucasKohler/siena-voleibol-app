// Gerador da matriz inicial de cobertura E2E (tarefa 1.5, change
// cobertura-e2e-integral). A partir das specs vigentes
// (openspec/specs/<modulo>/spec.md, incluindo Agenda) e da spec da propria
// change (verificacao-ponta-a-ponta), monta web/e2e/matriz/cobertura/:
// uma entrada por Requirement vigente, com a lista dos seus cenarios
// (#### Scenario), tela(s) A01-B08, exportacao de screens/, lote responsavel,
// forma de verificacao e, quando o cenario ja tem caso, o vinculo
// {cenario, arquivo, titulo} do teste Playwright.
//
// Uso (a partir de web/):  node e2e/matriz/gerar.mjs
//
// Reexecutar e seguro para os lotes seguintes: os vinculos de teste de cada
// cenario sao PRESERVADOS do JSON anterior (a fonte dos vinculos passa a ser
// o proprio JSON, preenchido lote a lote; TESTES_INICIAIS abaixo so semeia
// os que ja existiam em 1.5). Cenario novo na spec entra na lista do seu
// requisito sem vinculo (lacuna SEM_TESTE no relatorio de verificar.mjs ate
// o lote responsavel escrever o caso); requisito novo vira entrada nova.
// Tela nova em screens/ nasce com rota e estados vazios, o que o verificador
// reporta como erro estrutural ate SCREEN_META ser completada a mao.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = dirname(fileURLToPath(import.meta.url)); // web/e2e/matriz
const raizRepo = join(aqui, '..', '..', '..');
const caminhoMatriz = join(aqui, 'cobertura'); // telas.json + um <lote>.json por tarefa dona
const caminhoEPrincipal = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

const paraTextoRelativo = (caminhoAbsoluto) =>
  relative(raizRepo, caminhoAbsoluto).split('\\').join('/');

// ---------------------------------------------------------------------------
// Telas: nome, rota na app e estados significativos a cobrir. A exportacao
// (screens/<pasta>/<arquivo>.html) e descoberta do diretorio, nao decorada.
// ---------------------------------------------------------------------------

const SCREEN_META = {
  A01: { nome: 'Boas-vindas', rota: '/', estados: ['visitante sem sessão', 'sessão ativa com saída', 'entrada pública mesmo com falha da API'] },
  A02: { nome: 'Login', rota: '/login', estados: ['credenciais locais válidas', 'Google', 'credenciais inválidas e pausa de tentativas', 'link para recuperação (A20)'] },
  A03: { nome: 'Cadastro · Acesso', rota: '/cadastro/acesso', estados: ['credenciais locais com força de senha', 'Google', 'identificador em uso'] },
  A04: { nome: 'Cadastro · Dados', rota: '/cadastro/dados', estados: ['dados válidos', 'etapa omitida ou inválida'] },
  A05: { nome: 'Cadastro · Categoria', rota: '/cadastro/categoria', estados: ['uma das quatro categorias', 'categoria ausente ou inválida'] },
  A06: { nome: 'Cadastro · Em Análise', rota: '/cadastro/em-analise', estados: ['pendente com bloqueios de acesso', 'corrigir categoria', 'sair da conta', 'ativar push'] },
  A07: { nome: 'Início · Competição', rota: '/inicio', estados: ['home de competição preenchida', 'módulos vazios ou em falha', 'banner financeiro', 'próximo treino e etapa aberta'] },
  A08: { nome: 'Início · Base', rota: '/inicio', estados: ['home da base preenchida', 'módulos vazios ou em falha', 'recorte da base'] },
  A09: { nome: 'Agenda · Competições', rota: '/agenda', estados: ['mês com evento, treino e etapa', 'mês vazio', 'falha de consulta com nova tentativa', 'virada de mês civil'] },
  A10: { nome: 'Agenda · Aniversários', rota: '/agenda/aniversarios', estados: ['aniversariantes do mês em todas as categorias', 'destaque de hoje', '29 de fevereiro', 'mês vazio e acesso sem aprovação'] },
  A11: { nome: 'Cobranças', rota: '/cobrancas', estados: ['em aberto', 'comprovante em análise', 'paga', 'atrasada', 'recusada com reenvio', 'cancelada'] },
  A12: { nome: 'Pagar com PIX', rota: '/cobrancas/[id] (sheet sobre A11)', estados: ['QR e valor da cobrança', 'copiar PIX com toast e foco de retorno', 'PIX não configurado', 'enviar comprovante'] },
  A13: { nome: 'Treino · Presença', rota: '/treino', estados: ['pendente', 'confirmado com toast Alterar', 'ausente justificado', 'prazo fechado', 'distribuição e lista de confirmados'] },
  A14: { nome: 'Treino · Ausência', rota: '/treino (folha sobre A13)', estados: ['motivo rápido obrigatório', 'observação opcional', 'fechar sem enviar preserva a resposta'] },
  A15: { nome: 'Convocações · Disponibilidade', rota: '/convocacoes', estados: ['etapa aberta com prazo', 'posso ir / não posso', 'alterar até o prazo', 'limite do prazo'] },
  A16: { nome: 'Convocações · Lista Publicada', rota: '/convocacoes', estados: ['lista por posição', 'convocado', 'não convocado', 'outra categoria'] },
  A17: { nome: 'Convocações · Em Breve', rota: '/convocacoes', estados: ['após responder, aguardando publicação com a data prevista'] },
  A18: { nome: 'O Clube · Membros', rota: '/clube', estados: ['elenco e comissão por categoria', 'busca e filtro por posição', 'elenco vazio'] },
  A19: { nome: 'O Clube · Perfil do Membro', rota: '/clube/membros/[tipo]/[id]', estados: ['ficha da própria categoria', 'contato WhatsApp disponível', 'contato ausente', 'membro fora do recorte'] },
  A20: { nome: 'Recuperar Senha', rota: '/recuperar-senha', estados: ['link de uso único válido', 'vencido, usado ou substituído', 'revogação'] },
  A21: { nome: 'Notificações', rota: '/notificacoes', estados: ['não lidas e lidas com persistência', 'vazia', 'falha com nova tentativa', 'marcar individual e em lote', 'destino indisponível'] },
  A22: { nome: 'Meu Perfil', rota: '/meu-perfil', estados: ['edição válida', 'validação e edição concorrente', 'campos protegidos e outra conta', 'preferências de push', 'logout'] },
  B01: { nome: 'Admin Painel', rota: '/admin', estados: ['seletor fixo das quatro categorias', 'badges por categoria', 'sincronização entre abas', 'totais do recorte', 'acesso sem permissão'] },
  B02: { nome: 'Aprovar Cadastros', rota: '/admin/cadastros', estados: ['fila por categoria', 'aprovar', 'reclassificar categoria', 'recusar', 'liberar recusado', 'decisão desatualizada'] },
  B03: { nome: 'Treinos e Presença', rota: '/admin/treinos', estados: ['criar e editar avulso', 'série recorrente', 'confirmados, ausentes com justificativa e pendentes', 'lembrete manual', 'sessão sem elegíveis'] },
  B04: { nome: 'Lançar Etapa da Liga', rota: '/admin/etapas', estados: ['criar etapa e logística', 'cancelar', 'dados inválidos'] },
  B05: { nome: 'Montar Convocação', rota: '/admin/convocacoes', estados: ['seleção por posição e vagas', 'publicar', 'publicações concorrentes', 'seleção inválida'] },
  B06: { nome: 'Financeiro Admin', rota: '/admin/financeiro', estados: ['fila em análise', 'abrir bytes no bucket privado', 'confirmar PIX', 'recusar e reenviar', 'revisão concorrente', 'guarda expirada'] },
  B07: { nome: 'Nova Cobrança', rota: '/admin/financeiro/nova-cobranca', estados: ['lote para a categoria', 'atletas selecionados', 'PIX fixo do clube', 'valor e vencimento inválidos', 'gravação parcial'] },
  B08: { nome: 'Novo Evento na Agenda', rota: '/admin/agenda', estados: ['evento para uma categoria', 'evento para todas as categorias', 'recorrência semanal', 'editar e cancelar ocorrência', 'disputa entre admins'] },
};

// ---------------------------------------------------------------------------
// Mapeamento modulo -> padroes e refinamentos por requisito (titulo literal).
// Lotes sao os numeros da tasks.md da change. O lote da entrada e o lote
// principal do requisito; cenarios de integridade congelados em 4.3/5.2
// estao registrados em OBSERVACOES dos requisitos correspondentes.
// ---------------------------------------------------------------------------

const MODULOS = {
  agenda: {
    lote: '6.1', telas: ['B08', 'A09', 'A10'], papel: 'admin ativo (B08) / atleta ativo (A09, A10)',
    categoria: 'todas (evento geral ou da categoria, conforme o cenário)', verificacao: 'playwright',
    porRequisito: {
      'Publicação de eventos em B08': { telas: ['B08', 'A09'] },
      'Recorrência semanal de eventos': { telas: ['B08'] },
      'Edição e cancelamento por ocorrência': { telas: ['B08', 'A09'] },
      'Calendário mensal da categoria aprovada': { telas: ['A09'] },
      'Aniversariantes do mês de todo o clube': { telas: ['A10', 'A22'] },
    },
  },
  'api-plataforma': {
    lote: '6.4', telas: [], papel: 'n/a (transversal, sem tela própria)', categoria: 'n/a',
    verificacao: 'integracao-go',
  },
  'app-shell-pwa': {
    lote: '6.4', telas: [], papel: 'atleta/admin em qualquer tela', categoria: 'todas',
    verificacao: 'playwright+integracao-go',
  },
  autenticacao: {
    lote: '3.1', telas: ['A02'], papel: 'visitante/atleta/admin conforme o cenário',
    categoria: 'todas', verificacao: 'playwright',
    porRequisito: {
      'Credenciais locais e política de senha': { telas: ['A02', 'A03'] },
      'Limite de tentativas com recuperação automática': { telas: ['A02'] },
      'Entrada com Google': { telas: ['A02', 'A03'], lote: '3.2', papel: 'visitante/atleta' },
      'Sessão revogável e proteção de origem': { telas: ['A02', 'A06', 'A07', 'B01'] },
      'Acesso administrativo por papel': { telas: ['A02', 'B01'], papel: 'admin/atleta/coach' },
      'Recuperação de senha assistida em A20': { telas: ['A20', 'A02', 'B02'], papel: 'admin → atleta' },
    },
  },
  'banco-de-dados': {
    lote: '6.4', telas: [], papel: 'n/a (infraestrutura; runner sobe banco migrado)',
    categoria: 'quatro categorias do catálogo', verificacao: 'integracao-go',
  },
  'central-notificacoes': {
    lote: '6.2', telas: ['A21'], papel: 'atleta ativo / admin ativo', categoria: 'todas',
    verificacao: 'playwright',
  },
  'design-system-web': {
    lote: '2.2', telas: [], papel: 'atleta/admin nas jornadas', categoria: 'todas',
    verificacao: 'playwright',
    porRequisito: {
      'Catálogo de componentes só em desenvolvimento': { lote: '6.4' },
    },
  },
  'diretorio-do-clube': {
    lote: '3.3', telas: ['A18', 'A19'], papel: 'atleta ativo', categoria: 'categoria aprovada',
    verificacao: 'playwright',
    porRequisito: {
      'Contato por WhatsApp em A19': { telas: ['A19'] },
    },
  },
  'financeiro-pix': {
    lote: '5.1', telas: ['B07', 'A11', 'A12', 'B06'], papel: 'admin ativo / atleta titular',
    categoria: 'categoria da cobrança ou seleção', verificacao: 'playwright',
    porRequisito: {
      'Publicação de cobranças': { telas: ['B07'] },
      'Consulta da cobrança e pagamento PIX': { telas: ['A11', 'A12'] },
      'Envio de comprovante': { telas: ['A12', 'A11'] },
      'Acesso e guarda de comprovantes': { telas: ['A11', 'A12', 'B06'], verificacao: 'playwright+integracao-go' },
      'Revisão manual de comprovantes': { telas: ['B06'] },
      'Atraso, cancelamento e imutabilidade': { telas: ['A11', 'B06', 'B07'] },
    },
    observacoes: {
      'Acesso e guarda de comprovantes': 'Cenários de vencimento e guarda são executados pelo contrato de tempo (1.3/1.4); falha/guarda completos no lote 5.2.',
      'Revisão manual de comprovantes': 'Cenário de comprovante substituído é revisto no lote 5.3.',
    },
  },
  'gestao-de-cadastros': {
    lote: '3.1', telas: ['B02'], papel: 'admin ativo (coach apenas na tentativa negada)',
    categoria: 'categoria selecionada no painel', verificacao: 'playwright',
    porRequisito: {
      'Seed do primeiro administrador': { telas: ['A02', 'B01'], verificacao: 'playwright+integracao-go' },
    },
  },
  'inicio-atleta': {
    lote: '3.3', telas: ['A07', 'A08'], papel: 'atleta ativo', categoria: 'categoria aprovada (quatro)',
    verificacao: 'playwright',
    porRequisito: {
      'Pendências financeiras na Home': { telas: ['A07', 'A08', 'A11'] },
      'Próximas atividades no card Agenda': { telas: ['A07', 'A08', 'A09'] },
    },
  },
  'ligas-e-convocacao': {
    lote: '4.2', telas: ['B04', 'A15', 'A17', 'B05', 'A16'], papel: 'admin ativo / atleta da categoria',
    categoria: 'categoria da etapa', verificacao: 'playwright',
    porRequisito: {
      'Gerenciamento da etapa por categoria': { telas: ['B04'] },
      'Prazo e disponibilidade': { telas: ['A15', 'A17'] },
      'Montagem e publicação atômica': { telas: ['B05'] },
      'Consulta da lista publicada': { telas: ['A16'] },
      'Contrato de leitura para agenda': { telas: ['A09', 'A16'] },
    },
    observacoes: {
      'Montagem e publicação atômica': 'Cenários de publicações concorrentes e seleção inválida são congelados no lote 4.3.',
    },
  },
  'onboarding-atleta': {
    lote: '3.1', telas: ['A01', 'A03', 'A04', 'A05', 'A06'], papel: 'visitante/atleta pendente',
    categoria: 'escolhida no cadastro (quatro)', verificacao: 'playwright',
    porRequisito: {
      'Boas-vindas A01': { telas: ['A01', 'A02', 'A03'] },
      'Cadastro do atleta em quatro etapas': { telas: ['A03', 'A04', 'A05', 'A06'] },
      'Acesso durante a análise e saída de A06': { telas: ['A06'] },
      'Destino após a aprovação': { telas: ['A07', 'A08'], papel: 'atleta recém-aprovado' },
      'Opt-in para aviso de aprovação em A06': { telas: ['A06', 'A21'], lote: '6.3', verificacao: 'playwright+homologacao' },
    },
    observacoes: {
      'Cadastro do atleta em quatro etapas': 'Cenário de cadastro Google completo é do lote 3.2.',
    },
  },
  'painel-administrativo': {
    lote: '3.4', telas: ['B01', 'B02'], papel: 'admin ativo', categoria: 'selecionada (quatro)',
    verificacao: 'playwright',
    porRequisito: {
      'Atalho de Agenda no painel administrativo': { telas: ['B01', 'B08', 'A09'], lote: '6.1' },
    },
  },
  'perfil-atleta': {
    lote: '3.3', telas: ['A22'], papel: 'atleta ativo', categoria: 'categoria aprovada',
    verificacao: 'playwright',
    observacoes: {
      'Preferências de push persistidas': 'Cenário de ativação/desativação na instalação atual é do lote 6.3 (contrato local + homologação).',
    },
  },
  'treinos-e-presenca': {
    lote: '4.1', telas: ['B03', 'A13', 'A14'], papel: 'admin ativo / atleta elegível',
    categoria: 'categoria do treino', verificacao: 'playwright',
    porRequisito: {
      'Cadastro de sessões por categoria em B03': { telas: ['B03'] },
      'Recorrência semanal opcional': { telas: ['B03'] },
      'Responder ao treino em A13 e A14': { telas: ['A13', 'A14', 'A07', 'A08'] },
      'Prazo e titularidade da resposta': { telas: ['A13', 'A14'] },
      'Distribuição e lista de confirmados em A13': { telas: ['A13', 'B03'] },
      'Acompanhamento de respostas em B03': { telas: ['B03'] },
      'Lembretes automáticos de 24h e 5h': { telas: ['B03', 'A21'] },
      'Disparo manual em B03': { telas: ['B03'] },
    },
    observacoes: {
      'Responder ao treino em A13 e A14': 'Cenário de alteração concorrente é congelado no lote 4.3.',
      'Lembretes automáticos de 24h e 5h': 'Cenário de execução repetida/concorrência é congelado no lote 4.3; o contrato 1.3 já cobre as janelas.',
      'Disparo manual em B03': 'Cenário de dois pedidos em paralelo é congelado no lote 4.3.',
    },
  },
  'web-push': {
    lote: '6.3', telas: ['A21', 'A06', 'A22'], papel: 'atleta com opt-in por instalação',
    categoria: 'todas', verificacao: 'playwright+homologacao',
    porRequisito: {
      'Consentimento e inscrição por instalação': { telas: ['A06', 'A22'] },
      'Ativação em navegador compatível': { telas: ['A06', 'A22'] },
      'Entrega VAPID e inscrições inválidas': { telas: [], papel: 'API/push (sem tela própria)' },
      'Recepção e clique no service worker': { telas: ['A21'] },
      'Push de etapas e convocações': { telas: ['A15', 'A16', 'A21'] },
      'Web Push de nova cobrança': { telas: ['B07', 'A11', 'A21'], papel: 'admin → atleta titular' },
    },
  },
  'verificacao-ponta-a-ponta': {
    lote: '7.5', telas: [], papel: 'atleta e admin nas jornadas', categoria: 'todas',
    verificacao: 'playwright',
    porRequisito: {
      'Cobertura rastreável de telas e regras': { lote: '1.5' },
      'Resultado reproduzível e auditável': { lote: '7.2' },
      'Entrega documentada de evidências ao solicitante': { lote: '7.4' },
      'Evidência de integrações externas': { lote: '7.3', verificacao: 'playwright+homologacao' },
    },
  },
};

// Vínculos iniciais: somente testes que ja existem e ja passaram no runner
// real (smoke 1.1, massa 1.2 e contrato congelado 1.3 executado em 1.4).
// Os da massa sao de verificacao somente-leitura via API: provam a relacao
// indicada no cenario, mas o caso de UI do lote responsavel ainda e devido
// (ver 'observacao' de cada vinculo). Titulos sao os literais registrados.

const MASSA = 'e2e/fixtures/verificacao.spec.ts';
const CONTRATO = 'e2e/zz-contrato-tempo.spec.ts';
const SELECAO_CONTRATO = 'SIENA_E2E_CONTRATO_TEMPO=1 (scripts/testar-e2e.ps1 -RelogioControlado)';

const TESTES_INICIAIS = {
  'autenticacao/Entrada por e-mail ou telefone': {
    arquivo: 'e2e/smoke.spec.ts',
    titulo: 'login sintético chega ao painel admin pela mesma origem',
  },
  'autenticacao/Acesso vencido, usado ou substituído': {
    arquivo: CONTRATO, titulo: 'recuperacao assistida: limite de 30 minutos exclusivo e recusa sem consumir',
    selecao: SELECAO_CONTRATO,
  },
  'banco-de-dados/Categorias presentes após migrar': {
    arquivo: MASSA, titulo: 'quatro categorias, papeis e estados conferem com a seed',
    observacao: 'Massa 1.2 somente-leitura via API; o lote 6.4 complementa com migrações idempotentes e catálogo.',
  },
  'painel-administrativo/Cadastros contados nos recortes corretos': {
    arquivo: MASSA, titulo: 'painel B01 e fila B02 conferem as contagens da massa',
  },
  'gestao-de-cadastros/Abertura com filtro e consulta sem filtro': {
    arquivo: MASSA, titulo: 'painel B01 e fila B02 conferem as contagens da massa',
    observacao: 'Totais e consulta de recusados via API; a interação da fila é do lote 3.1/3.4.',
  },
  'diretorio-do-clube/Busca, posição e comissão': {
    arquivo: MASSA, titulo: 'clube recorta o elenco por categoria e projeta contato',
    observacao: 'Recorte e projeção via API; busca e filtro na tela A18 são do lote 3.3.',
  },
  'diretorio-do-clube/Consulta a membro da categoria': {
    arquivo: MASSA, titulo: 'clube recorta o elenco por categoria e projeta contato',
    observacao: 'Ficha via API; abertura e contato em A19 são do lote 3.3.',
  },
  'treinos-e-presenca/Denominador e seleção do treino': {
    arquivo: MASSA, titulo: 'treinos: distribuicao conhecida, serie e passado conferem',
    observacao: 'Distribuição conhecida via API; a tela A13 é do lote 4.1.',
  },
  'treinos-e-presenca/Sem treino ou sem elegíveis': {
    arquivo: MASSA, titulo: 'treinos: sessao sem elegiveis tem totais zerados e listas vazias',
  },
  'treinos-e-presenca/Último instante antes do fechamento': {
    arquivo: CONTRATO, titulo: 'treino: resposta aberta somente antes de inicio-3h, com persistencia e releitura',
    selecao: SELECAO_CONTRATO,
  },
  'treinos-e-presenca/Horários e elegibilidade': {
    arquivo: CONTRATO, titulo: 'lembretes automaticos: janelas 24h/5h do ciclo global com contagens e idempotencia',
    selecao: SELECAO_CONTRATO,
    observacao: 'Janelas e idempotência no ciclo; elegibilidade de push por inscrição é do lote 6.3.',
  },
  'treinos-e-presenca/Execução repetida, concorrência ou retomada': {
    arquivo: CONTRATO, titulo: 'lembretes automaticos: janelas 24h/5h do ciclo global com contagens e idempotencia',
    selecao: SELECAO_CONTRATO,
  },
  'ligas-e-convocacao/Leitura por categoria e data': {
    arquivo: MASSA, titulo: 'ligas: quatro estados, vagas e convocacao publicada conferem',
    observacao: 'Quatro estados conferidos via API; as telas são dos lotes 4.2/6.1.',
  },
  'ligas-e-convocacao/Visualização de A16': {
    arquivo: MASSA, titulo: 'ligas: quatro estados, vagas e convocacao publicada conferem',
    observacao: 'Lista publicada via API; a tela A16 é do lote 4.2.',
  },
  'ligas-e-convocacao/Fronteira do prazo e categoria': {
    arquivo: CONTRATO, titulo: 'liga: resposta exclusiva no prazo e encerramento inclusivo no ciclo',
    selecao: SELECAO_CONTRATO,
  },
  'agenda/Consulta ao calendário com três origens': {
    arquivo: MASSA, titulo: 'agenda: mes integrado, serie, cancelado, virada e aniversarios conferem',
    observacao: 'Integração via API; o calendário A09 é do lote 6.1.',
  },
  'agenda/Aniversários entre categorias': {
    arquivo: MASSA, titulo: 'agenda: mes integrado, serie, cancelado, virada e aniversarios conferem',
    observacao: 'Lista via API; a tela A10 é do lote 6.1.',
  },
  'agenda/Limite civil do mês e destinos': {
    arquivo: CONTRATO, titulo: 'agenda: virada de mes civil semiaberta em America/Sao_Paulo',
    selecao: SELECAO_CONTRATO,
    observacao: 'Fronteira civil via API; destinos na tela A09 são do lote 6.1.',
  },
  'financeiro-pix/Consultar cobranças próprias': {
    arquivo: MASSA, titulo: 'financeiro: PIX, estados, bytes no S3 e privacidade conferem',
    observacao: 'Estados e valores via API; as telas A11/A12 são do lote 5.1.',
  },
  'financeiro-pix/PIX ainda não configurado': {
    arquivo: MASSA, titulo: 'financeiro: PIX, estados, bytes no S3 e privacidade conferem',
    observacao: 'Só na variante -SemPix do runner; com PIX o mesmo caso afirma o código sintético.',
  },
  'financeiro-pix/Acesso autorizado ao envio': {
    arquivo: MASSA, titulo: 'financeiro: PIX, estados, bytes no S3 e privacidade conferem',
  },
  'financeiro-pix/Acesso fora do escopo': {
    arquivo: MASSA, titulo: 'financeiro: PIX, estados, bytes no S3 e privacidade conferem',
    observacao: 'Outra atleta recebe 404 e o S3 anônimo não devolve os objetos conferidos.',
  },
  'financeiro-pix/Vencer sem perder a opção de enviar': {
    arquivo: CONTRATO, titulo: 'vencimento: so transiciona apos o dia civil do vencimento no clube',
    selecao: SELECAO_CONTRATO,
  },
  'financeiro-pix/Expirar o arquivo sem apagar a revisão': {
    arquivo: CONTRATO, titulo: 'guarda: comprovante revisado sai do bucket exatamente aos 90 dias',
    selecao: SELECAO_CONTRATO,
  },
  'central-notificacoes/Avisos por destinatário e categoria': {
    arquivo: MASSA, titulo: 'notificacoes respeitam conta, categoria e leitura',
    observacao: 'Recorte por conta/categoria via API; a central A21 é do lote 6.2.',
  },
  'verificacao-ponta-a-ponta/Mudança de data civil': {
    arquivo: CONTRATO, titulo: 'alinhamento: navegador e servidor leem o mesmo instante e o mesmo dia civil',
    selecao: SELECAO_CONTRATO,
  },
};

// ---------------------------------------------------------------------------
// Montagem (exportada para reuso pelo verificador e pelos testes)
// ---------------------------------------------------------------------------

export function slug(texto) {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function lerCenariosSpec(caminhoAbsoluto) {
  const linhas = readFileSync(caminhoAbsoluto, 'utf8').split(/\r?\n/);
  const requisitos = [];
  const porTitulo = new Map();
  let atual = null;
  for (const linha of linhas) {
    const req = /^### Requirement: (.+)$/.exec(linha);
    if (req) {
      atual = { requisito: req[1].trim(), cenarios: [] };
      requisitos.push(atual);
      continue;
    }
    const cen = /^#### Scenario: (.+)$/.exec(linha);
    if (cen && atual) {
      atual.cenarios.push(cen[1].trim());
      porTitulo.set(cen[1].trim(), atual.requisito);
    }
  }
  return { requisitos, porTitulo };
}

export function inventarioTelas(raiz = raizRepo) {
  const dirScreens = join(raiz, 'screens');
  const pastas = readdirSync(dirScreens)
    .filter((nome) => /^[ab]\d\d-/.test(nome) && statSync(join(dirScreens, nome)).isDirectory())
    .sort();
  return pastas.map((pasta) => {
    const id = pasta.slice(0, 3).toUpperCase();
    const html = readdirSync(join(dirScreens, pasta)).find((nome) => nome.endsWith('.html'));
    const meta = SCREEN_META[id] ?? { nome: pasta.slice(4).split('-').join(' '), rota: '', estados: [] };
    return {
      id,
      nome: meta.nome,
      rota: meta.rota,
      exportacao: html ? `screens/${pasta}/${html}` : '',
      estadosSignificativos: meta.estados,
    };
  });
}

function especificacoes(raiz) {
  const lista = [];
  const dirSpecs = join(raiz, 'openspec', 'specs');
  for (const modulo of readdirSync(dirSpecs).sort()) {
    const arq = join(dirSpecs, modulo, 'spec.md');
    if (existsSync(arq) && statSync(arq).isFile()) lista.push({ modulo, caminho: arq });
  }
  lista.push({
    modulo: 'verificacao-ponta-a-ponta',
    caminho: join(raiz, 'openspec', 'changes', 'cobertura-e2e-integral', 'specs', 'verificacao-ponta-a-ponta', 'spec.md'),
  });
  return lista;
}

/**
 * Lê a matriz: a pasta (telas.json + um <lote>.json por tarefa dona, para os
 * lotes andarem em paralelo) ou um JSON único com telas e cenarios (cópias).
 */
export function lerMatriz(caminho) {
  if (!statSync(caminho).isDirectory()) return JSON.parse(readFileSync(caminho, 'utf8'));
  const ler = (nome) => JSON.parse(readFileSync(join(caminho, nome), 'utf8'));
  const lotes = readdirSync(caminho).filter((nome) => nome.endsWith('.json') && nome !== 'telas.json').sort();
  const cenarios = lotes.flatMap((nome) => {
    const { cenarios: entradas } = ler(nome);
    const fora = entradas.find((entrada) => `${entrada.lote}.json` !== nome);
    if (fora) throw new Error(`matriz: ${fora.id} é do lote ${fora.lote}, mas está em ${nome}`);
    return entradas;
  });
  return { ...ler('telas.json'), cenarios };
}

function gravarMatriz(pasta, { cenarios, ...cabecalho }) {
  const gravar = (nome, dados) => writeFileSync(join(pasta, nome), `${JSON.stringify(dados, null, 2)}\n`, 'utf8');
  mkdirSync(pasta, { recursive: true });
  for (const nome of readdirSync(pasta)) if (nome.endsWith('.json')) rmSync(join(pasta, nome));
  gravar('telas.json', cabecalho);
  for (const lote of new Set(cenarios.map((c) => c.lote))) {
    gravar(`${lote}.json`, { lote, cenarios: cenarios.filter((c) => c.lote === lote) });
  }
}

function vinculosAnteriores(caminho) {
  const porCenario = new Map();
  const porEntrada = new Map();
  if (existsSync(caminho)) {
    const antigo = lerMatriz(caminho);
    for (const entrada of antigo.cenarios ?? []) {
      porEntrada.set(entrada.id, entrada);
      for (const teste of entrada.testes ?? []) {
        // um cenário pode ter vários vínculos (contrato local, homologação, papéis)
        const chave = `${entrada.moduloSpec}/${entrada.requisito}/${teste.cenario}`;
        porCenario.set(chave, [...(porCenario.get(chave) ?? []), teste]);
      }
    }
  }
  return { porCenario, porEntrada };
}

export function montarMatriz(raiz = raizRepo, caminhoAntigo = caminhoMatriz) {
  const telas = inventarioTelas(raiz);
  const anteriores = vinculosAnteriores(caminhoAntigo);
  const cenarios = [];
  const idsVistos = new Set();
  const chavesVistas = new Set();

  for (const { modulo, caminho } of especificacoes(raiz)) {
    const config = MODULOS[modulo];
    if (!config) throw new Error(`Módulo de spec sem mapeamento em MODULOS: ${modulo}`);
    const specRelativo = paraTextoRelativo(caminho);
    const { requisitos } = lerCenariosSpec(caminho);
    for (const { requisito, cenarios: titulos } of requisitos) {
      let id = `${modulo}-${slug(requisito)}`;
      let sufixo = 2;
      while (idsVistos.has(id)) id = `${modulo}-${slug(requisito)}-${sufixo++}`;
      idsVistos.add(id);
      const refinamento = config.porRequisito?.[requisito] ?? {};

      const testes = [];
      for (const tituloCenario of titulos) {
        chavesVistas.add(`${modulo}/${requisito}/${tituloCenario}`);
        const anterior = anteriores.porCenario.get(`${modulo}/${requisito}/${tituloCenario}`);
        const inicialBruto = TESTES_INICIAIS[`${modulo}/${tituloCenario}`];
        const inicial = inicialBruto
          ? { cenario: tituloCenario, arquivo: inicialBruto.arquivo, titulo: inicialBruto.titulo,
              ...(inicialBruto.selecao ? { selecao: inicialBruto.selecao } : {}),
              ...(inicialBruto.observacao ? { observacao: inicialBruto.observacao } : {}) }
          : null;
        testes.push(...(anterior ?? (inicial ? [inicial] : [])));
      }

      const entrada = {
        id,
        titulo: requisito,
        moduloSpec: modulo,
        requisito,
        spec: specRelativo,
        telas: refinamento.telas ?? config.telas,
        papel: refinamento.papel ?? config.papel,
        categoria: refinamento.categoria ?? config.categoria,
        lote: refinamento.lote ?? config.lote,
        verificacao: refinamento.verificacao ?? config.verificacao,
        cenariosSpec: titulos,
        testes,
      };
      const anteriorEntrada = anteriores.porEntrada.get(id);
      const observacao = anteriorEntrada?.observacao ?? config.observacoes?.[requisito];
      if (observacao) entrada.observacao = observacao;
      cenarios.push(entrada);
    }
  }

  const removidos = [...anteriores.porCenario.keys()].filter((chave) => !chavesVistas.has(chave));
  return {
    matriz: {
      versao: 1,
      change: 'cobertura-e2e-integral',
      tarefa: '1.5',
      geradoPor: 'web/e2e/matriz/gerar.mjs (preserva os vínculos de teste dos arquivos anteriores)',
      descricao:
        'Matriz inicial de telas, estados e cenários: uma entrada por requisito vigente, com os seus cenários, tela(s), lote e testes Playwright quando já existem. A referência à exportação do Stitch está na seção telas (exportacao por id). Cenário sem vínculo em testes é lacuna explícita — ver docs/testes-e2e.md.',
      telas,
      cenarios,
    },
    removidos,
  };
}

function main() {
  const { matriz, removidos } = montarMatriz();
  for (const chave of removidos) console.log(`[matriz] vínculo saiu da spec e foi descartado: ${chave}`);
  gravarMatriz(caminhoMatriz, matriz);
  const totalCenarios = matriz.cenarios.reduce((soma, c) => soma + c.cenariosSpec.length, 0);
  // Por cenário DISTINTO, como no verificador: vários vínculos para o mesmo
  // cenário (contrato local + homologação futura) contam uma vez só aqui.
  const comTeste = matriz.cenarios.reduce(
    (soma, c) => soma + new Set(c.testes.map((t) => t.cenario)).size,
    0,
  );
  console.log(
    `[matriz] telas=${matriz.telas.length} entradas=${matriz.cenarios.length} cenariosSpec=${totalCenarios} comTeste=${comTeste} semTeste=${totalCenarios - comTeste} -> ${paraTextoRelativo(caminhoMatriz)}`,
  );
}

if (caminhoEPrincipal) main();
