import { CardBase } from './card-base';
import { CardIndisponivel, CarregandoCard, type EstadoDoCard } from './estado-do-card';
import { formatarMoeda } from '../formato';

// Posição 1 da Home (D2): Cobranças do titular, no topo dos cards. A Change 3
// entrega o estado vazio; o módulo financeiro preenche `disponivel` com a
// contagem e o total em centavos por estado acionável e mantém o link para
// /cobrancas. Uma consulta bem-sucedida sem pendências pode mostrar "Tudo em
// dia"; a ausência de módulo não simula essa situação.
export type ResumoDeCobrancas = {
  quantidadeEmAberto: number;
  totalEmCentavos: number;
};

type Props = {
  estado: EstadoDoCard<ResumoDeCobrancas>;
};

export function CardDeCobrancas({ estado }: Props) {
  const disponivel = estado.estado === 'disponivel';

  return (
    <CardBase
      id="card-cobrancas"
      cartao="cobrancas"
      titulo="Cobranças"
      icone="account_balance_wallet"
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
      {estado.estado === 'disponivel' &&
        (estado.dados.quantidadeEmAberto === 0 ? (
          <div className="flex flex-col gap-space-1">
            <span className="font-title text-title-lg text-sucesso">
              Tudo em dia
            </span>
            <span className="font-body text-body-sm text-on-surface-variant">
              Nenhuma cobrança pendente.
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-space-1">
            <span className="font-title text-title-lg text-carmim-800">
              {estado.dados.quantidadeEmAberto}{' '}
              {estado.dados.quantidadeEmAberto === 1
                ? 'cobrança em aberto'
                : 'cobranças em aberto'}
            </span>
            <span className="font-body text-body-sm text-carmim-600 tabular-nums">
              {formatarMoeda(estado.dados.totalEmCentavos)} em aberto
            </span>
          </div>
        ))}
    </CardBase>
  );
}
