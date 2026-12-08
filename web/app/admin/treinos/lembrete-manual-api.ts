// Contrato manual compartilhado com a API (D4): o POST de B03 leva apenas a
// categoria selecionada e a API responde quantos atletas tiveram envio
// programado, nunca quantos aparelhos. Os erros exclusivos da vaga manual usam
// o envelope único da API e viram feedbacks distintos na tela; qualquer outra
// falha continua sendo falha, sem presumir sucesso.

export type ResultadoDoLembreteManual =
  | { tipo: 'agendado'; agendados: number }
  | { tipo: 'limite' }
  | { tipo: 'semElegiveis' }
  | { tipo: 'prazo' }
  | { tipo: 'acesso'; status: number }
  | { tipo: 'falha' };

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

// O contrato de sucesso só existe com pelo menos um atleta contemplado: o
// servidor responde 422 quando não há destinatário, então 200 sem quantidade
// válida (inclusive zero) não pode virar "enviado" na tela.
function agendadosDoCorpo(valor: unknown): number | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const agendados = valor.agendados;
  return typeof agendados === 'number' &&
    Number.isInteger(agendados) &&
    agendados >= 1
    ? agendados
    : null;
}

async function codigoDoErro(resposta: Response): Promise<string | null> {
  const corpo = (await resposta.json().catch(() => null)) as unknown;
  if (!ehRegistro(corpo)) {
    return null;
  }
  const erro = corpo.error;
  if (!ehRegistro(erro)) {
    return null;
  }
  return typeof erro.code === 'string' ? erro.code : null;
}

async function buscarResposta(
  treinoId: string,
  categoria: string,
): Promise<Response | null> {
  try {
    return await fetch(
      `/api/admin/treinos/${encodeURIComponent(treinoId)}/lembrete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoria }),
        cache: 'no-store',
        credentials: 'same-origin',
      },
    );
  } catch {
    return null;
  }
}

export async function enviarLembreteManual(
  treinoId: string,
  categoria: string,
): Promise<ResultadoDoLembreteManual> {
  const resposta = await buscarResposta(treinoId, categoria);
  if (resposta === null) {
    return { tipo: 'falha' };
  }

  if (resposta.status === 401 || resposta.status === 403) {
    // A página decide entre sessão expirada e acesso restrito, como nas demais
    // escritas de B03.
    return { tipo: 'acesso', status: resposta.status };
  }

  if (resposta.ok) {
    const corpo = (await resposta.json().catch(() => null)) as unknown;
    const agendados = agendadosDoCorpo(corpo);
    return agendados === null
      ? { tipo: 'falha' }
      : { tipo: 'agendado', agendados };
  }

  const codigo = await codigoDoErro(resposta);
  if (resposta.status === 409 && codigo === 'reminder_already_used') {
    return { tipo: 'limite' };
  }
  if (resposta.status === 422 && codigo === 'no_eligible_recipients') {
    return { tipo: 'semElegiveis' };
  }
  if (resposta.status === 409 && codigo === 'response_deadline_closed') {
    return { tipo: 'prazo' };
  }
  return { tipo: 'falha' };
}
