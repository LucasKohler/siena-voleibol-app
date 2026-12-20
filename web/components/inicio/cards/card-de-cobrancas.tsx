import { CardBase } from './card-base';
import { CardIndisponivel, CarregandoCard, type EstadoDoCard } from './estado-do-card';
import { formatarMoeda } from '../formato';

// Posição 1 da Home (D2): Cobranças do titular, no topo dos cards. A Home
// alimenta `disponivel` com a contagem e o total em centavos de cada estado
// acionável (open e overdue) vindos de GET /api/atleta/inicio; atrasadas
// ausentes contam como zero, como nas fixtures anteriores. Com pendência em
// um estado, uma linha por estado presente é exibida e o card inteiro abre
// /cobrancas; zero nos dois estados mostra "Tudo em dia", sem banner de
// pendência. `vazio` continua a ausência do módulo — nunca simula quitação.
// Os totais aceitam bigint porque a soma exata em centavos pode passar do
// inteiro seguro (e do int64); números pequenos seguem `number`, como antes.
export type ResumoDeCobrancas = {
  quantidadeEmAberto: number;
  totalEmCentavos: number | bigint;
  quantidadeAtrasada?: number;
  totalAtrasadoEmCentavos?: number | bigint;
};

type Props = {
  estado: EstadoDoCard<ResumoDeCobrancas>;
};

export function CardDeCobrancas({ estado }: Props) {
  const disponivel = estado.estado === 'disponivel';
  const quantidadeEmAberto =
    estado.estado === 'disponivel'
      ? (estado.dados.quantidadeEmAberto ?? 0)
      : 0;
  const quantidadeAtrasada =
    estado.estado === 'disponivel'
      ? (estado.dados.quantidadeAtrasada ?? 0)
      : 0;
  const temPendencia = quantidadeEmAberto > 0 || quantidadeAtrasada > 0;
  const variante = disponivel && temPendencia ? 'alerta' : 'padrao';

  let conteudoDisponivel = null;
  if (estado.estado === 'disponivel') {
    const totalEmAberto = estado.dados.totalEmCentavos ?? 0;
    const totalAtrasado = estado.dados.totalAtrasadoEmCentavos ?? 0;

    if (quantidadeEmAberto === 0 && quantidadeAtrasada === 0) {
      conteudoDisponivel = (
        <div className="flex flex-col gap-space-1">
          <span className="font-title text-title-lg text-sucesso">
            Tudo em dia
          </span>
          <span className="font-body text-body-sm text-on-surface-variant">
            Nenhuma cobrança pendente.
          </span>
        </div>
      );
    } else {
      conteudoDisponivel = (
        <div className="flex flex-col gap-space-3">
          <p className="font-body text-body-sm font-semibold text-carmim-800">
            Há pendências em seu nome
          </p>
          {quantidadeEmAberto > 0 && (
            <div className="flex flex-col gap-space-1">
              <span className="font-title text-title-lg text-carmim-800">
                {quantidadeEmAberto}{' '}
                {quantidadeEmAberto === 1
                  ? 'cobrança em aberto'
                  : 'cobranças em aberto'}
              </span>
              <span className="font-body text-body-sm text-carmim-600 tabular-nums">
                {formatarMoeda(totalEmAberto)} em aberto
              </span>
            </div>
          )}
          {quantidadeAtrasada > 0 && (
            <div className="flex flex-col gap-space-1">
              <span className="font-title text-title-lg text-carmim-800">
                {quantidadeAtrasada}{' '}
                {quantidadeAtrasada === 1
                  ? 'cobrança atrasada'
                  : 'cobranças atrasadas'}
              </span>
              <span className="font-body text-body-sm text-carmim-600 tabular-nums">
                {formatarMoeda(totalAtrasado)} em atraso
              </span>
            </div>
          )}
        </div>
      );
    }
  }

  return (
    <CardBase
      id="card-cobrancas"
      cartao="cobrancas"
      titulo="Cobranças"
      icone="account_balance_wallet"
      variante={variante}
      href={disponivel ? '/cobrancas' : undefined}
    >
      {estado.estado === 'vazio' && (
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Cobranças ainda indisponíveis.
        </p>
      )}
      {estado.estado === 'carregando' && <CarregandoCard />}
      {estado.estado === 'indisponivel' && (
        <CardIndisponivel aoTentarNovamente={estado.aoTentarNovamente} />
      )}
      {conteudoDisponivel}
    </CardBase>
  );
}
