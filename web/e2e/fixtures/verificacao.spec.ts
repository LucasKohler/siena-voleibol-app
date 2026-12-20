// Verificacao da massa sintetica (tarefa 1.2): cruza seed.sql, APIs reais
// e objetos do bucket privado antes dos casos de UI das tarefas seguintes.
// E somente leitura — nenhum caso aqui muta a massa, por isso a verificacao
// passa em qualquer ordem de execucao e nao vaza estado entre casos. A ordem
// de registro e direta por padrao; SIENA_E2E_ORDEM_INVERTIDA=1 (ou a chave
// -OrdemInvertida do runner) registra os mesmos casos invertidos na mesma
// execucao, sem reconstruir a stack — ver o rodape deste arquivo.

import { expect, type Browser, type Page } from '@playwright/test';

import {
  CATEGORIA_SEM_ELEGIVEIS,
  CATEGORIAS,
  COBRANCAS,
  CONTAS,
  EVENTOS,
  ETAPAS,
  PAINEL_ESPERADO,
  PIX_SINTETICO,
  TREINO_DISTRIBUICAO,
  TREINO_SEM_ELEGIVEIS,
  chaveDoObjeto,
} from './dados';
import { arquivoPorTipo } from './arquivos';
import { abrirContexto, sessaoAtual, testComPapeis, tentarLogin, type SessaoDePapel } from './papeis';

interface RespostaJson<T> {
  status: number;
  corpo: T;
}

async function lerJson<T>(pagina: Page, caminho: string): Promise<RespostaJson<T>> {
  return pagina.evaluate(async (url: string) => {
    const resposta = await fetch(url, { credentials: 'same-origin' });
    const corpo = (await resposta.json().catch(() => null)) as unknown;
    return { status: resposta.status, corpo: corpo as never };
  }, caminho);
}

/** YYYY-MM corrente (ou deslocado) em America/Sao_Paulo, no formato ?mes= da Agenda. */
function mesRelativoSP(deslocamento: number): string {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const ano = Number(partes.find((p) => p.type === 'year')?.value);
  const mes = Number(partes.find((p) => p.type === 'month')?.value);
  const total = ano * 12 + (mes - 1) + deslocamento;
  const novoAno = Math.floor(total / 12);
  const novoMes = (total % 12) + 1;
  return `${novoAno}-${String(novoMes).padStart(2, '0')}`;
}

/** Contexto minimo que os casos da massa consomem (fixtures de papeis.ts). */
interface ContextoDaMassa {
  browser: Browser;
  paginaAdmin: Page;
  paginaVisitante: Page;
  abrirPaginaDe: (chave: string) => Promise<SessaoDePapel>;
}

interface CasoDaMassa {
  titulo: string;
  executar: (contexto: ContextoDaMassa) => Promise<void>;
}

// Os nove casos da massa em ordem de registro canonica. A ordem padrao e a
// direta; SIENA_E2E_ORDEM_INVERTIDA=1 inverte esta lista no registro (ver o
// rodape do arquivo), dentro da mesma execucao do runner.
const CASOS_DA_MASSA: CasoDaMassa[] = [
  {
    titulo: 'quatro categorias, papeis e estados conferem com a seed',
    executar: async ({ browser, paginaVisitante, abrirPaginaDe }: ContextoDaMassa) => {
    const categorias = await lerJson<{ categories: Array<{ id: string }> }>(paginaVisitante, '/api/cadastro/categorias');
    expect(categorias.status).toBe(200);
    // As quatro oficiais, mais a fixture vazia do treino sem elegiveis.
    expect(categorias.corpo.categories.map((c) => c.id)).toEqual([...CATEGORIAS, CATEGORIA_SEM_ELEGIVEIS]);

    const visitante = await sessaoAtual(paginaVisitante);
    expect(visitante).toBeNull();

    // Admin principal (ambiente da execucao), segundo admin e coach ativos.
    const principal = await abrirPaginaDe('adminPrincipal');
    expect(await sessaoAtual(principal.pagina)).toMatchObject({ role: 'admin', status: 'active' });

    const segundo = await abrirPaginaDe('admin2');
    expect(await sessaoAtual(segundo.pagina)).toMatchObject({
      user_id: CONTAS.admin2.id,
      role: 'admin',
      status: 'active',
    });

    const coach = await abrirPaginaDe('coach');
    expect(await sessaoAtual(coach.pagina)).toMatchObject({
      user_id: CONTAS.coach.id,
      role: 'coach',
      status: 'active',
    });

    const titular = await abrirPaginaDe('mascCompTitular');
    expect(await sessaoAtual(titular.pagina)).toMatchObject({
      user_id: CONTAS.mascCompTitular.id,
      role: 'athlete',
      status: 'active',
    });

    // Recusado nao ganha sessao; pendente autentica como pendente.
    const recusado = await tentarLogin(browser, CONTAS.mascCompRecusado.identificador, CONTAS.mascCompRecusado.senha);
    expect(recusado.status).toBe(403);
    expect(recusado.sessao).toBeNull();

    const pendente = await tentarLogin(browser, CONTAS.mascCompPendente.identificador, CONTAS.mascCompPendente.senha);
    expect(pendente.status).toBe(200);
    expect(pendente.sessao).toMatchObject({ role: 'athlete', status: 'pending_approval' });

    // Admin inativo autentica, mas o painel administrativo barra (403).
    const contextoInativo = await abrirContexto(browser);
    try {
      const paginaInativa = await contextoInativo.newPage();
      await paginaInativa.goto('/login');
      const login = await contextoInativo.request.post('/api/auth/login', {
        data: { identifier: CONTAS.adminInativo.identificador, password: CONTAS.adminInativo.senha },
        headers: { Origin: new URL(paginaInativa.url()).origin },
      });
      expect(login.status()).toBe(200);
      expect(await sessaoAtual(paginaInativa)).toMatchObject({ role: 'admin', status: 'pending_approval' });
      const painel = await contextoInativo.request.get('/api/admin/painel');
      expect(painel.status()).toBe(403);
    } finally {
      await contextoInativo.close();
    }
    },
  },

  {
    titulo: 'painel B01 e fila B02 conferem as contagens da massa',
    executar: async ({ paginaAdmin }: ContextoDaMassa) => {
    const painel = await lerJson<{
      categories: Array<{
        category_id: string;
        active_athletes: number;
        pending_registrations: number;
        pending_receipts: number;
        pending_total: number;
      }>;
    }>(paginaAdmin, '/api/admin/painel');
    expect(painel.status).toBe(200);
    expect(painel.corpo.categories.map((c) => c.category_id)).toEqual([...CATEGORIAS, CATEGORIA_SEM_ELEGIVEIS]);
    for (const linha of painel.corpo.categories) {
      if (linha.category_id === CATEGORIA_SEM_ELEGIVEIS) {
        // Fixture do treino sem elegiveis: presente no painel, sempre zerada.
        expect(linha, linha.category_id).toMatchObject({
          active_athletes: 0,
          pending_registrations: 0,
          pending_receipts: 0,
          pending_total: 0,
        });
        continue;
      }
      const esperado = PAINEL_ESPERADO[linha.category_id as keyof typeof PAINEL_ESPERADO];
      expect(linha.active_athletes, linha.category_id).toBe(esperado.ativos);
      expect(linha.pending_registrations, linha.category_id).toBe(esperado.pendentes);
      expect(linha.pending_receipts, linha.category_id).toBe(esperado.comprovantesEmAnalise);
      expect(linha.pending_total, linha.category_id).toBe(esperado.pendentes + esperado.comprovantesEmAnalise);
    }

    const fila = await lerJson<{ total: number; registrations: Array<{ user_id: string; category_id: string }> }>(
      paginaAdmin,
      '/api/admin/cadastros',
    );
    expect(fila.status).toBe(200);
    expect(fila.corpo.total).toBe(4);
    expect(new Set(fila.corpo.registrations.map((r) => r.category_id))).toEqual(new Set(CATEGORIAS));

    const recusados = await lerJson<{ total: number }>(paginaAdmin, '/api/admin/cadastros?status=rejected');
    expect(recusados.status).toBe(200);
    expect(recusados.corpo.total).toBe(4);
    },
  },

  {
    titulo: 'clube recorta o elenco por categoria e projeta contato',
    executar: async ({ abrirPaginaDe }: ContextoDaMassa) => {
    const titular = await abrirPaginaDe('mascCompTitular');
    const elenco = await lerJson<{
      athletes: Array<{ id: string; name: string }>;
      staff: Array<{ name: string }>;
    }>(titular.pagina, '/api/atleta/clube/membros');
    expect(elenco.status).toBe(200);
    const nomes = elenco.corpo.athletes.map((a) => a.name);
    expect(nomes).toContain('José María Fernández de los Ángeles Júnior');
    expect(nomes).toContain('Google Masc Comp');
    expect(nomes).not.toContain('María Clara Rodrigues de Almeida Santos');

    const nomesComissao = elenco.corpo.staff.map((s) => s.name);
    expect(nomesComissao).toContain('Comissão E2E Compartilhada');
    expect(nomesComissao).toContain('Auxiliar E2E Masc Comp');

    // A ficha de A19 vem envelopada: { member: { has_whatsapp_contact } }.
    const comContato = await lerJson<{ member: { has_whatsapp_contact: boolean } }>(
      titular.pagina,
      `/api/atleta/clube/membros/atleta/${CONTAS.mascCompTitular.id}`,
    );
    expect(comContato.corpo.member.has_whatsapp_contact).toBe(true);
    const semContato = await lerJson<{ member: { has_whatsapp_contact: boolean } }>(
      titular.pagina,
      `/api/atleta/clube/membros/atleta/${CONTAS.mascCompSegundo.id}`,
    );
    expect(semContato.corpo.member.has_whatsapp_contact).toBe(false);
    },
  },

  {
    titulo: 'treinos: distribuicao conhecida, serie e passado conferem',
    executar: async ({ paginaAdmin, abrirPaginaDe }: ContextoDaMassa) => {
    const detalhe = await lerJson<{
      totais: { going: number; absent: number; pending: number; total: number };
      confirmados: Array<{ nome: string }>;
      ausentes: Array<{ nome: string; motivo: string | null; observacao: string | null }>;
      pendentes: Array<{ nome: string }>;
    }>(paginaAdmin, `/api/admin/treinos/${TREINO_DISTRIBUICAO.distribuicaoId}`);
    expect(detalhe.status).toBe(200);
    expect(detalhe.corpo.totais).toEqual(TREINO_DISTRIBUICAO.totais);
    expect(detalhe.corpo.confirmados.map((c) => c.nome)).toEqual(['José María Fernández de los Ángeles Júnior']);
    expect(detalhe.corpo.ausentes).toEqual([
      expect.objectContaining({ nome: 'Caio Menezes Rocha', motivo: 'estudos', observacao: null }),
      expect.objectContaining({ nome: 'Rafael Souza Lima', motivo: 'trabalho' }),
    ]);
    expect(detalhe.corpo.pendentes.map((p) => p.nome)).toEqual(['Google Masc Comp']);

    const titular = await abrirPaginaDe('mascCompTitular');
    const minhaResposta = await lerJson<{ resposta: { estado: string }; totais: { total: number } }>(
      titular.pagina,
      `/api/atleta/treinos/${TREINO_DISTRIBUICAO.distribuicaoId}`,
    );
    expect(minhaResposta.corpo.resposta.estado).toBe('going');
    expect(minhaResposta.corpo.totais.total).toBe(4);

    const listaAdmin = await lerJson<{ treinos: Array<{ id: string; titulo: string; revisao: number }> }>(
      paginaAdmin,
      '/api/admin/treinos?categoria=masc_comp',
    );
    const serie = listaAdmin.corpo.treinos.filter((t) => TREINO_DISTRIBUICAO.serieIds.includes(t.id));
    expect(serie).toHaveLength(2);
    expect(serie[0].titulo).toBe(serie[1].titulo);
    expect(serie.find((t) => t.id === TREINO_DISTRIBUICAO.serieIds[0])?.revisao).toBe(2);
    },
  },

  {
    titulo: 'treinos: sessao sem elegiveis tem totais zerados e listas vazias',
    executar: async ({ paginaAdmin }: ContextoDaMassa) => {
    // Caso genuino de sessao sem elegiveis: a sessao 406 esta na categoria
    // fixture vazia, que nao tem nenhuma ficha ativa (as quatro oficiais
    // seguem populadas e ja foram conferidas nos casos acima).
    const detalhe = await lerJson<{
      totais: { going: number; absent: number; pending: number; total: number };
      confirmados: unknown[];
      ausentes: unknown[];
      pendentes: unknown[];
    }>(paginaAdmin, `/api/admin/treinos/${TREINO_SEM_ELEGIVEIS.id}`);
    expect(detalhe.status).toBe(200);
    expect(detalhe.corpo.totais).toEqual({ going: 0, absent: 0, pending: 0, total: 0 });
    expect(detalhe.corpo.confirmados).toEqual([]);
    expect(detalhe.corpo.ausentes).toEqual([]);
    expect(detalhe.corpo.pendentes).toEqual([]);

    const lista = await lerJson<{ treinos: Array<{ id: string }> }>(
      paginaAdmin,
      `/api/admin/treinos?categoria=${CATEGORIA_SEM_ELEGIVEIS}`,
    );
    expect(lista.status).toBe(200);
    expect(lista.corpo.treinos.map((t) => t.id)).toContain(TREINO_SEM_ELEGIVEIS.id);
    },
  },

  {
    titulo: 'ligas: quatro estados, vagas e convocacao publicada conferem',
    executar: async ({ paginaAdmin, abrirPaginaDe }: ContextoDaMassa) => {
    const mascAdmin = await lerJson<{
      etapas: Array<{ id: string; estado: string; vagas: Record<string, number> }>;
    }>(paginaAdmin, '/api/admin/etapas?categoria=masc_comp');
    expect(mascAdmin.status).toBe(200);
    const aberta = mascAdmin.corpo.etapas.find((e) => e.id === ETAPAS.abertaMascComp);
    expect(aberta?.estado).toBe('open_availability');
    expect(aberta?.vagas).toMatchObject({ setter: 1, outside_hitter: 2, opposite: 1, libero: 1 });
    expect(mascAdmin.corpo.etapas.find((e) => e.id === ETAPAS.fechadaMascComp)?.estado).toBe('closed_waiting_list');

    // Abertura efetiva pelo relogio: a aberta (501) segue com a disponibilidade
    // aberta para a titular (prazo futuro ancorado na seed) e a fechada (502)
    // nao reabre, mesmo com resposta afirmativa gravada.
    const titularMasc = await abrirPaginaDe('mascCompTitular');
    const detalheAberta = await lerJson<{
      estado: string;
      disponibilidade_aberta: boolean;
      disponibilidade: { disponivel: boolean; revisao: number } | null;
    }>(titularMasc.pagina, `/api/atleta/etapas/${ETAPAS.abertaMascComp}`);
    expect(detalheAberta.status).toBe(200);
    expect(detalheAberta.corpo.estado).toBe('open_availability');
    expect(detalheAberta.corpo.disponibilidade_aberta).toBe(true);
    expect(detalheAberta.corpo.disponibilidade).toEqual({ disponivel: true, revisao: 1 });
    const detalheFechada = await lerJson<{
      estado: string;
      disponibilidade_aberta: boolean;
    }>(titularMasc.pagina, `/api/atleta/etapas/${ETAPAS.fechadaMascComp}`);
    expect(detalheFechada.status).toBe(200);
    expect(detalheFechada.corpo.estado).toBe('closed_waiting_list');
    expect(detalheFechada.corpo.disponibilidade_aberta).toBe(false);

    const femAdmin = await lerJson<{ etapas: Array<{ id: string; estado: string }> }>(
      paginaAdmin,
      '/api/admin/etapas?categoria=fem_comp',
    );
    expect(femAdmin.corpo.etapas.find((e) => e.id === ETAPAS.publicadaFemComp)?.estado).toBe('published');

    const femBaseAdmin = await lerJson<{ etapas: Array<{ id: string; estado: string }> }>(
      paginaAdmin,
      '/api/admin/etapas?categoria=fem_base',
    );
    expect(femBaseAdmin.corpo.etapas.find((e) => e.id === ETAPAS.canceladaFemBase)?.estado).toBe('cancelled');

    const convocada = await abrirPaginaDe('femCompTitular');
    const listaConvocada = await lerJson<{
      etapa: { id: string; estado: string };
      convocado: boolean;
      convocados: Array<{ id: string; nome: string; grupo: string }>;
    }>(convocada.pagina, `/api/atleta/etapas/${ETAPAS.publicadaFemComp}/lista`);
    expect(listaConvocada.status).toBe(200);
    expect(listaConvocada.corpo.etapa).toMatchObject({
      id: ETAPAS.publicadaFemComp,
      estado: 'published',
    });
    expect(listaConvocada.corpo.convocados).toEqual([
      {
        id: CONTAS.femCompTitular.id,
        nome: 'María Clara Rodrigues de Almeida Santos',
        grupo: 'opposite',
      },
    ]);
    expect(listaConvocada.corpo.convocado).toBe(true);

    const elegivelFora = await abrirPaginaDe('femCompSegunda');
    const listaFora = await lerJson<{
      etapa: { id: string; estado: string };
      convocado: boolean;
      convocados: Array<{ id: string; nome: string; grupo: string }>;
    }>(elegivelFora.pagina, `/api/atleta/etapas/${ETAPAS.publicadaFemComp}/lista`);
    expect(listaFora.status).toBe(200);
    expect(listaFora.corpo.etapa).toMatchObject({
      id: ETAPAS.publicadaFemComp,
      estado: 'published',
    });
    // A lista e a mesma para a categoria inteira; so o indicador pessoal muda.
    expect(listaFora.corpo.convocados).toEqual(listaConvocada.corpo.convocados);
    expect(listaFora.corpo.convocado).toBe(false);
    },
  },

  {
    titulo: 'agenda: mes integrado, serie, cancelado, virada e aniversarios conferem',
    executar: async ({ abrirPaginaDe }: ContextoDaMassa) => {
    const titular = await abrirPaginaDe('mascCompTitular');
    const mes = mesRelativoSP(0);
    const itens = await lerJson<{ mes: string; itens: Array<{ id: string; tipo: string }> }>(
      titular.pagina,
      `/api/atleta/agenda/itens?mes=${mes}`,
    );
    expect(itens.status).toBe(200);
    expect(itens.corpo.mes).toBe(mes);
    const idsDoMes = itens.corpo.itens.map((i) => i.id);
    // Mesmo mes: treino de distribuicao, etapa aberta e evento geral.
    expect(idsDoMes).toContain(TREINO_DISTRIBUICAO.distribuicaoId);
    expect(idsDoMes).toContain(ETAPAS.abertaMascComp);
    expect(idsDoMes).toContain(EVENTOS.geral);

    const vazio = await lerJson<{ itens: unknown[] }>(titular.pagina, `/api/atleta/agenda/itens?mes=${mesRelativoSP(-2)}`);
    expect(vazio.corpo.itens).toEqual([]);

    const geral = await lerJson<{ titulo: string }>(titular.pagina, `/api/atleta/agenda/eventos/${EVENTOS.geral}`);
    expect(geral.status).toBe(200);
    expect(geral.corpo.titulo).toBe('Evento Geral E2E');

    const femBase = await abrirPaginaDe('femBaseTitular');
    const cancelado = await lerJson<unknown>(femBase.pagina, `/api/atleta/agenda/eventos/${EVENTOS.canceladoFemBase}`);
    expect(cancelado.status).toBe(404);

    const fem = await abrirPaginaDe('femCompTitular');
    for (const [indice, eventoId] of EVENTOS.serieSeletiva.entries()) {
      const detalheEvento = await lerJson<{ titulo: string; revisao?: number }>(
        fem.pagina,
        `/api/atleta/agenda/eventos/${eventoId}`,
      );
      expect(detalheEvento.status, `serie ${indice}`).toBe(200);
    }
    const editada = await lerJson<{ titulo: string }>(fem.pagina, `/api/atleta/agenda/eventos/${EVENTOS.serieSeletiva[1]}`);
    expect(editada.corpo.titulo).toContain('editada');

    const aniversarios = await lerJson<{
      aniversariantes: Array<{ nome: string; dia: number; mes: number }>;
    }>(titular.pagina, '/api/atleta/agenda/aniversarios');
    expect(aniversarios.status).toBe(200);
    const porNome = new Map(aniversarios.corpo.aniversariantes.map((a) => [a.nome, a]));
    expect(porNome.get('José María Fernández de los Ángeles Júnior')?.dia).toBe(5);
    expect(porNome.get('Base Titular Masc')?.dia).toBe(12);
    expect(porNome.get('Base Titular Fem')?.dia).toBe(20);
    expect(porNome.has('Rui Recusado Masc Comp')).toBe(false);

    // O evento da virada (606) e da masc_base; a leitura e pela sessao dela.
    const mascBase = await abrirPaginaDe('mascBaseTitular');
    const proximoMes = await lerJson<{ itens: Array<{ id: string }> }>(
      mascBase.pagina,
      `/api/atleta/agenda/itens?mes=${mesRelativoSP(1)}`,
    );
    expect(proximoMes.corpo.itens.map((i) => i.id)).toContain(EVENTOS.viradaDeMes);
    },
  },

  {
    titulo: 'financeiro: PIX, estados, bytes no S3 e privacidade conferem',
    executar: async ({ paginaAdmin, abrirPaginaDe }: ContextoDaMassa) => {
    const titular = await abrirPaginaDe('mascCompTitular');
    const pix = await lerJson<{ codigo_pix: string | null }>(titular.pagina, '/api/atleta/financeiro/pix');
    expect(pix.status).toBe(200);
    if (process.env.SIENA_E2E_SEED_COM_PIX === 'nao') {
      expect(pix.corpo.codigo_pix).toBeNull();
    } else {
      expect(pix.corpo.codigo_pix).toBe(PIX_SINTETICO);
    }

    const lista = await lerJson<{ cobrancas: Array<{ id: string; valor_centavos: string; status: string }> }>(
      titular.pagina,
      '/api/atleta/cobrancas',
    );
    expect(lista.status).toBe(200);
    const minhas = COBRANCAS.filter((c) => c.atletaChave === 'mascCompTitular');
    for (const cobranca of minhas) {
      const item = lista.corpo.cobrancas.find((i) => i.id === cobranca.id);
      expect(item?.valor_centavos, cobranca.titulo).toBe(cobranca.valorCentavos);
      expect(item?.status, cobranca.titulo).toBe(cobranca.status);
    }

    // Bytes: a URL assinada da propria atleta (e do admin no escopo) devolve
    // exatamente os bytes versionados da fixture, para cada envio com arquivo.
    for (const cobranca of COBRANCAS.filter((c) => c.envios.length > 0)) {
      const dona = cobranca.atletaChave === 'mascCompTitular' ? titular : await abrirPaginaDe(cobranca.atletaChave);
      const detalhe = await lerJson<{ comprovantes: Array<{ id: string; resultado: string | null }> }>(
        dona.pagina,
        `/api/atleta/cobrancas/${cobranca.id}`,
      );
      expect(detalhe.status, cobranca.titulo).toBe(200);
      for (const envio of cobranca.envios) {
        expect(detalhe.corpo.comprovantes.find((e) => e.id === envio.id)?.resultado).toBe(envio.revisao);
        const acesso = await lerJson<{ url: string }>(
          dona.pagina,
          `/api/atleta/cobrancas/${cobranca.id}/comprovantes/${envio.id}`,
        );
        expect(acesso.status, `${cobranca.titulo}/${envio.id}`).toBe(200);
        const resposta = await fetch(acesso.corpo.url);
        expect(resposta.status).toBe(200);
        const bytesLidos = Buffer.from(await resposta.arrayBuffer());
        expect(bytesLidos.equals(arquivoPorTipo(envio.arquivo).bytes), `${cobranca.titulo}/${envio.id}`).toBe(true);
      }
    }

    const acessoAdmin = await lerJson<{ url: string }>(
      paginaAdmin,
      `/api/admin/cobrancas/${COBRANCAS[2].id}/comprovantes/${COBRANCAS[2].envios[0].id}`,
    );
    expect(acessoAdmin.status).toBe(200);
    const respostaAdmin = await fetch(acessoAdmin.corpo.url);
    expect(respostaAdmin.status).toBe(200);
    const bytesAdmin = Buffer.from(await respostaAdmin.arrayBuffer());
    expect(bytesAdmin.equals(arquivoPorTipo(COBRANCAS[2].envios[0].arquivo).bytes)).toBe(true);

    // Outra atleta nao le o comprovante alheio: mesmo 404 de inexistente.
    const outra = await abrirPaginaDe('mascCompSegundo');
    const alheio = await lerJson<unknown>(
      outra.pagina,
      `/api/atleta/cobrancas/${COBRANCAS[2].id}/comprovantes/${COBRANCAS[2].envios[0].id}`,
    );
    expect(alheio.status).toBe(404);

    // Privacidade no S3: sem credencial, nenhum objeto da massa responde 200.
    const endpoint = process.env.SIENA_E2E_S3_ENDPOINT ?? process.env.S3_ENDPOINT;
    const bucket = process.env.SIENA_E2E_S3_BUCKET ?? process.env.S3_BUCKET ?? 'comprovantes';
    if (!endpoint) {
      throw new Error('Endpoint S3 da execucao ausente: rode pelo scripts/testar-e2e.ps1 (SIENA_E2E_S3_ENDPOINT).');
    }
    for (const cobranca of COBRANCAS) {
      for (const envio of cobranca.envios) {
        const chave = chaveDoObjeto(cobranca.id, envio.id, envio.arquivo);
        const anonima = await fetch(`${endpoint.replace(/\/$/, '')}/${bucket}/${chave}`);
        expect(anonima.status, chave).not.toBe(200);
      }
    }
    },
  },

  {
    titulo: 'notificacoes respeitam conta, categoria e leitura',
    executar: async ({ abrirPaginaDe }: ContextoDaMassa) => {
    const titular = await abrirPaginaDe('mascCompTitular');
    const caixa = await lerJson<{
      notifications: Array<{ title: string; read_at: string | null }>;
      unread_count: number;
    }>(titular.pagina, '/api/notificacoes');
    expect(caixa.status).toBe(200);
    const titulos = caixa.corpo.notifications.map((n) => n.title);
    expect(titulos).toContain('Cobrança E2E criada');
    expect(titulos).toContain('Lembrete E2E lido');
    expect(titulos).not.toContain('Aviso de outra categoria');
    expect(caixa.corpo.unread_count).toBe(1);
    expect(caixa.corpo.notifications.find((n) => n.title === 'Lembrete E2E lido')?.read_at).not.toBeNull();

    const fem = await abrirPaginaDe('femCompTitular');
    const caixaFem = await lerJson<{ notifications: Array<{ title: string }> }>(fem.pagina, '/api/notificacoes');
    expect(caixaFem.corpo.notifications.map((n) => n.title)).toContain('Cobrança E2E criada fem');
    expect(caixaFem.corpo.notifications.map((n) => n.title)).not.toContain('Cobrança E2E criada');
    },
  },
];

// Ordem de registro: direta por padrao. Com SIENA_E2E_ORDEM_INVERTIDA=1 (a
// chave -OrdemInvertida do runner faz isso), os mesmos nove casos sao
// registrados invertidos dentro da mesma execucao — a stack e montada uma
// unica vez e nenhum caso depende de reconstrucao por caso. A linha abaixo
// deixa a ordem conferivel no log, e o reporter do Playwright imprime cada
// caso na ordem em que roda. Selecionar um arquivo/caso direto continua
// valendo (a inversao so reordena este registro); o smoke roda fora daqui.
const inverterOrdem = process.env.SIENA_E2E_ORDEM_INVERTIDA === '1';
const casosEmOrdem = inverterOrdem ? [...CASOS_DA_MASSA].reverse() : CASOS_DA_MASSA;
console.log(
  `[massa 1.2] ordem ${inverterOrdem ? 'invertida' : 'direta'} (${casosEmOrdem.length} casos): ${casosEmOrdem.map((c) => c.titulo).join(' | ')}`,
);

testComPapeis.describe('massa 1.2', () => {
  for (const caso of casosEmOrdem) {
    testComPapeis(caso.titulo, caso.executar);
  }
});
