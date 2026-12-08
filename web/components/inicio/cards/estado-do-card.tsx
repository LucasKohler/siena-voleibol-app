import { Botao } from '@/components/ui/botao';

// Contrato de encaixe dos cards da Home (D2). O módulo de cada posição é dono
// do seu componente e da sua consulta; a Home só escolhe o estado inicial.
// `vazio` é a ausência de dados da Change 3, `carregando` é a transição da
// consulta e `indisponivel` é uma falha distinguível do vazio. `disponivel`
// carrega o resumo tipado que o módulo publicar.
export type EstadoDoCard<T> =
  | { estado: 'vazio' }
  | { estado: 'carregando' }
  | { estado: 'disponivel'; dados: T }
  | { estado: 'indisponivel'; aoTentarNovamente?: () => void };

export function CarregandoCard() {
  return (
    <p role="status" className="font-body text-body-sm text-on-surface-variant">
      Carregando…
    </p>
  );
}

export function CardIndisponivel({
  aoTentarNovamente,
}: {
  aoTentarNovamente?: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-space-2">
      <p role="alert" className="font-body text-body-sm text-carmim-800">
        Não foi possível carregar este card agora.
      </p>
      {aoTentarNovamente ? (
        <Botao
          variante="secundario"
          onClick={aoTentarNovamente}
          className="rounded"
        >
          Tentar novamente
        </Botao>
      ) : null}
    </div>
  );
}
