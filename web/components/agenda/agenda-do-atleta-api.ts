// Contrato HTTP da leitura da Agenda do atleta (A09/A10): o calendário
// mensal unificado (GET /api/atleta/agenda/itens?mes=AAAA-MM), o detalhe
// autorizado de um evento do clube (GET /api/atleta/agenda/eventos/{id}) e
// os aniversariantes do mês corrente em todo o clube (GET
// /api/atleta/agenda/aniversarios). O recorte — categoria aprovada para o
// calendário e o detalhe, todo o elenco ativo para os aniversários — sai
// sempre da sessão na API; a tela nunca envia categoria nem completa campo
// ausente com dado de exemplo: valor fora do contrato vira erro de leitura
// e a tela oferece nova tentativa.
//
// A projeção anterior de etapas (GET /api/atleta/agenda) e os próximos
// itens do card da Home (GET /api/atleta/agenda/proximos) são contratos
// próprios de ligas e da Home; esta leitura não os altera.
//
// Os erros chegam no envelope único da API ({error:{code,message}}); a
// classe abaixo guarda status HTTP e código para a tela distinguir 401
// (sessão), 403 (papel), 404 (evento fora do recorte, sem revelá-lo) e as
// demais falhas de fonte, que pedem nova tentativa sem lista parcial.

export type OrigemDoItem = 'evento' | 'treino' | 'liga';

// Item do calendário mensal: a origem distingue a fonte; o tipo é o slug
// de B08 para o evento do clube ("game"|"friendly"|"tryout"|"social"),
// "treino" para a sessão e "competicao" para a etapa de liga. O destino
// interno é resolvido no servidor a partir do UUID.
export type ItemDaAgenda = {
  origem: OrigemDoItem;
  id: string;
  tipo: string;
  titulo: string;
  inicio: string;
  local: string;
  destino: string;
  // Sinal visual de etapa de liga com disponibilidade aberta; opcional no
  // contrato para preservar itens de outras origens e respostas antigas.
  convocacaoAberta?: boolean;
};

export type ItensDoMes = {
  mes: string;
  itens: ItemDaAgenda[];
};

// Detalhe de um evento vigente visível à sessão: só os campos públicos ao
// atleta, com a descrição omitida pela API quando nula.
export type DetalheDoEvento = {
  id: string;
  tipo: string;
  titulo: string;
  inicio: string;
  local: string;
  descricao: string | null;
};

// Projeção mínima de A10: apenas nome, dia e mês do nascimento — nunca
// ano, idade ou contato. Categoria e posição principal ajudam a
// identificar o aniversariante e são opcionais.
export type Aniversariante = {
  nome: string;
  dia: number;
  mes: number;
  categoriaNome?: string | null;
  posicaoPrincipal?: string | null;
};

// Mês e dia correntes em America/Sao_Paulo como inteiros, com os
// aniversariantes ativos do mês em todo o clube, na ordem da API, e a
// projeção do mês seguinte quando o contrato a entrega.
export type Aniversarios = {
  mes: number;
  hoje: number;
  aniversariantes: Aniversariante[];
  mesSeguinte?: Aniversariante[];
};

export class ErroDaConsultaDaAgenda extends Error {
  readonly status: number;
  readonly codigo: string | null;

  constructor(status: number, codigo: string | null = null, mensagem = 'operação não concluída') {
    super(mensagem);
    this.name = 'ErroDaConsultaDaAgenda';
    this.status = status;
    this.codigo = codigo;
  }
}

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function textoNaoVazio(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

function textoOpcional(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

function instanteRfc3339(valor: unknown): string | null {
  if (typeof valor !== 'string' || valor === '') {
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(valor)) {
    return null;
  }
  return Number.isNaN(Date.parse(valor)) ? null : valor;
}

function inteiroNaFaixa(valor: unknown, minimo: number, maximo: number): number | null {
  return typeof valor === 'number' &&
    Number.isInteger(valor) &&
    valor >= minimo &&
    valor <= maximo
    ? valor
    : null;
}

function origemValida(valor: unknown): OrigemDoItem | null {
  return valor === 'evento' || valor === 'treino' || valor === 'liga' ? valor : null;
}

// Aceita os nomes do contrato da agenda para o sinal de disponibilidade
// aberta da etapa de liga, sem transformar ausência em motivo de erro de
// leitura de itens de outra origem. Um booleano explícito tem prioridade
// sobre o estado textual da etapa.
function convocacaoAbertaDoItem(valor: Record<string, unknown>): boolean {
  const sinaisBooleanos = [
    valor.convocacao_aberta,
    valor.convocacaoAberta,
    valor.disponibilidade_aberta,
    valor.disponibilidadeAberta,
    valor.etapa_aberta,
    valor.etapaAberta,
  ];
  const explicito = sinaisBooleanos.find(
    (sinal): sinal is boolean => typeof sinal === 'boolean',
  );
  if (explicito !== undefined) {
    return explicito;
  }
  if (typeof valor.estado === 'string') {
    const estado = valor.estado.trim().toLowerCase();
    return estado === 'open_availability' || estado === 'aberta';
  }
  return false;
}

// Lê um item do calendário mensal no contrato exato
// {origem,id,tipo,titulo,inicio,local,destino}.
export function lerItemDaAgenda(valor: unknown): ItemDaAgenda | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const origem = origemValida(valor.origem);
  const id = textoNaoVazio(valor.id);
  const tipo = textoNaoVazio(valor.tipo);
  const titulo = textoNaoVazio(valor.titulo);
  const inicio = instanteRfc3339(valor.inicio);
  const local = textoNaoVazio(valor.local);
  const destino = textoNaoVazio(valor.destino);
  if (
    origem === null ||
    id === null ||
    tipo === null ||
    titulo === null ||
    inicio === null ||
    local === null ||
    destino === null
  ) {
    return null;
  }
  const item: ItemDaAgenda = { origem, id, tipo, titulo, inicio, local, destino };
  if (origem === 'liga' && convocacaoAbertaDoItem(valor)) {
    item.convocacaoAberta = true;
  }
  return item;
}

// Lê o envelope {mes,itens} do calendário mensal. A lista vazia é válida
// (mês sem itens); item fora do contrato invalida a leitura inteira.
export function lerItensDoMes(valor: unknown): ItensDoMes | null {
  if (!ehRegistro(valor) || !Array.isArray(valor.itens)) {
    return null;
  }
  const mes = textoNaoVazio(valor.mes);
  if (mes === null || !/^\d{4}-\d{2}$/.test(mes)) {
    return null;
  }
  const itens: ItemDaAgenda[] = [];
  for (const bruto of valor.itens) {
    const item = lerItemDaAgenda(bruto);
    if (item === null) {
      return null;
    }
    itens.push(item);
  }
  return { mes, itens };
}

// Lê o detalhe autorizado do evento: {id,tipo,titulo,inicio,local,
// descricao?}, com a descrição ausente ou nula virando null.
export function lerDetalheDoEvento(valor: unknown): DetalheDoEvento | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const id = textoNaoVazio(valor.id);
  const tipo = textoNaoVazio(valor.tipo);
  const titulo = textoNaoVazio(valor.titulo);
  const inicio = instanteRfc3339(valor.inicio);
  const local = textoNaoVazio(valor.local);
  if (id === null || tipo === null || titulo === null || inicio === null || local === null) {
    return null;
  }
  return {
    id,
    tipo,
    titulo,
    inicio,
    local,
    descricao: textoOpcional(valor.descricao),
  };
}

// Lê um aniversariante no contrato mínimo {nome,dia,mes}, com
// categoria_nome e posicao_principal opcionais: qualquer campo a mais de
// identificação não entra — só os campos aprovados são lidos.
export function lerAniversariante(valor: unknown): Aniversariante | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const nome = textoNaoVazio(valor.nome);
  const dia = inteiroNaFaixa(valor.dia, 1, 31);
  const mes = inteiroNaFaixa(valor.mes, 1, 12);
  if (nome === null || dia === null || mes === null) {
    return null;
  }
  const aniversariante: Aniversariante = { nome, dia, mes };
  const categoria =
    textoOpcional(valor.categoria_nome) ?? textoOpcional(valor.categoriaNome);
  if (categoria !== null) {
    aniversariante.categoriaNome = categoria;
  }
  const posicao =
    textoOpcional(valor.posicao_principal) ??
    textoOpcional(valor.posicaoPrincipal);
  if (posicao !== null) {
    aniversariante.posicaoPrincipal = posicao;
  }
  return aniversariante;
}

// Lê a resposta de A10: {mes, hoje, aniversariantes, mes_seguinte}, com
// mes e hoje inteiros da data civil corrente do clube (nunca objeto nem
// texto). O mês seguinte é lido quando presente e permanece lista vazia
// por omissão para compatibilidade com respostas sem o campo.
export function lerAniversarios(valor: unknown): Aniversarios | null {
  if (!ehRegistro(valor) || !Array.isArray(valor.aniversariantes)) {
    return null;
  }
  const mes = inteiroNaFaixa(valor.mes, 1, 12);
  const hoje = inteiroNaFaixa(valor.hoje, 1, 31);
  if (mes === null || hoje === null) {
    return null;
  }
  const aniversariantes: Aniversariante[] = [];
  for (const bruto of valor.aniversariantes) {
    const aniversariante = lerAniversariante(bruto);
    if (aniversariante === null) {
      return null;
    }
    aniversariantes.push(aniversariante);
  }
  const resultado: Aniversarios = { mes, hoje, aniversariantes };
  const brutoSeguinte =
    valor.mes_seguinte !== undefined
      ? valor.mes_seguinte
      : valor.mesSeguinte;
  if (brutoSeguinte !== undefined) {
    if (!Array.isArray(brutoSeguinte)) {
      return null;
    }
    const mesSeguinte: Aniversariante[] = [];
    for (const bruto of brutoSeguinte) {
      const aniversariante = lerAniversariante(bruto);
      if (aniversariante === null) {
        return null;
      }
      mesSeguinte.push(aniversariante);
    }
    resultado.mesSeguinte = mesSeguinte;
  }
  return resultado;
}

function lerCodigoDoErro(valor: unknown): string | null {
  if (!ehRegistro(valor) || !ehRegistro(valor.error)) {
    return null;
  }
  return textoNaoVazio(valor.error.code);
}

async function lerCorpoDaResposta(resposta: Response): Promise<unknown> {
  return (await resposta.json().catch(() => null)) as unknown;
}

// Resposta não-2xx vira ErroDaConsultaDaAgenda com status e código do
// envelope; o corpo só é lido uma vez, no caminho do erro.
async function lancarSeErro(resposta: Response): Promise<void> {
  if (resposta.ok) {
    return;
  }
  const dados = await lerCorpoDaResposta(resposta);
  throw new ErroDaConsultaDaAgenda(resposta.status, lerCodigoDoErro(dados));
}

// Consulta o calendário mensal unificado da categoria da sessão. Sem o
// mês, a API usa o mês corrente no relógio do servidor em
// America/Sao_Paulo; a tela sempre informa o mês selecionado.
export async function listarItensDoMes(mes: string): Promise<ItensDoMes> {
  const resposta = await fetch(
    `/api/atleta/agenda/itens?mes=${encodeURIComponent(mes)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  );
  await lancarSeErro(resposta);
  const lidos = lerItensDoMes(await lerCorpoDaResposta(resposta));
  if (lidos === null) {
    throw new ErroDaConsultaDaAgenda(
      resposta.status,
      null,
      'resposta do calendário fora do contrato',
    );
  }
  return lidos;
}

// Consulta o detalhe autorizado de um evento do clube. Inexistente,
// cancelado ou de outra categoria é o mesmo 404 uniforme da API: a tela
// mostra indisponibilidade sem revelar o evento alheio.
export async function consultarEventoDoAtleta(eventoId: string): Promise<DetalheDoEvento> {
  const resposta = await fetch(
    `/api/atleta/agenda/eventos/${encodeURIComponent(eventoId)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  );
  await lancarSeErro(resposta);
  const lido = lerDetalheDoEvento(await lerCorpoDaResposta(resposta));
  if (lido === null) {
    throw new ErroDaConsultaDaAgenda(
      resposta.status,
      null,
      'resposta do detalhe do evento fora do contrato',
    );
  }
  return lido;
}

// Consulta os aniversariantes do mês corrente de todo o clube, com a
// referência civil (mes/hoje) do relógio da API em America/Sao_Paulo.
export async function listarAniversarios(): Promise<Aniversarios> {
  const resposta = await fetch('/api/atleta/agenda/aniversarios', {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  await lancarSeErro(resposta);
  const lidos = lerAniversarios(await lerCorpoDaResposta(resposta));
  if (lidos === null) {
    throw new ErroDaConsultaDaAgenda(
      resposta.status,
      null,
      'resposta dos aniversários fora do contrato',
    );
  }
  return lidos;
}
