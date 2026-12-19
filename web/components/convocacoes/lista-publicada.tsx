import Link from 'next/link';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import {
  agruparConvocadosDaLista,
  type DisponibilidadeDoAtleta,
  type EtapaDaConvocacao,
  type ListaPublicadaDoAtleta,
} from './convocacoes-api';
import {
  formatarDataCompleta,
  formatarHora,
  formatarHorarioDaApresentacao,
  formatarMoedaEmCentavos,
  formatarResumoDaEtapa,
} from './formato';

// A16 · lista publicada (screens/a16-convocacoes-lista, decisão 4): o
// banner pessoal sai somente do `convocado` devolvido pela API 3.2 — a
// disponibilidade registrada é só histórico exibido ao lado, nunca prova
// de convocação. Abaixo, o par de informações da etapa (horário como
// "Apresentação" só quando explícito, senão "Início" em HHhMM, e taxa com
// atalho para Cobranças), a data como "Publicada em" só quando explícita,
// senão "Previsão" em dd/mm/aaaa, e a mesma lista oficial para toda a
// categoria, agrupada pelo grupo congelado de cada convocado, na ordem do
// catálogo. Sem lista lida,
// carregamento ou erro recuperável com nova tentativa: nenhum nome aparece
// por dedução.

const CORES_DO_AVATAR = [
  'bg-carmim-600 text-on-primary',
  'bg-tinta-700 text-on-primary',
  'bg-info text-on-info',
  'bg-avatar-laranja text-on-primary',
  'bg-avatar-roxo text-on-primary',
  'bg-avatar-petroleo text-on-primary',
];

type Props = {
  etapa: EtapaDaConvocacao;
  disponibilidade: DisponibilidadeDoAtleta | null;
  lista: ListaPublicadaDoAtleta | null;
  carregando: boolean;
  erro: boolean;
  aoTentarNovamente: () => void;
};

function iniciaisDoNome(nome: string): string {
  const partes = nome.trim().split(/\s+/);
  const primeira = partes[0]?.[0] ?? '';
  const ultima =
    partes.length > 1 ? (partes[partes.length - 1]?.[0] ?? '') : '';
  return `${primeira}${ultima}`.toUpperCase();
}

export function ListaPublicada({
  etapa,
  disponibilidade,
  lista,
  carregando,
  erro,
  aoTentarNovamente,
}: Props) {
  if (lista === null) {
    if (erro) {
      return (
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar a lista publicada
            </h2>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            A lista de {etapa.titulo} foi publicada pela comissão, mas a
            leitura falhou. Tente novamente: nenhum nome é mostrado sem a
            lista oficial.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={aoTentarNovamente}
          >
            Tentar novamente
          </Botao>
        </Card>
      );
    }
    return (
      <p role="status" className="font-body text-body-lg text-on-surface-variant">
        Carregando a lista publicada…
      </p>
    );
  }

  const resumo = formatarResumoDaEtapa(lista.etapa.inicio);
  const apresentacao = lista.etapa.horarioApresentacao !== undefined
    ? formatarHorarioDaApresentacao(lista.etapa.horarioApresentacao)
    : null;
  const horarioInicio =
    (lista.etapa.horarioInicio !== undefined
      ? formatarHorarioDaApresentacao(lista.etapa.horarioInicio)
      : null) ?? formatarHora(lista.etapa.inicio);
  const rotuloDoHorario = apresentacao !== null ? 'Apresentação' : 'Início';
  const horarioExibido = apresentacao ?? horarioInicio;
  const dataPublicada = lista.etapa.publicadaEm !== undefined
    ? formatarDataCompleta(lista.etapa.publicadaEm)
    : null;
  const dataPrevisao = formatarDataCompleta(lista.etapa.previsaoPublicacao);
  const textoDaPublicacao =
    dataPublicada !== null
      ? `Publicada em ${dataPublicada}`
      : dataPrevisao !== null
        ? `Previsão ${dataPrevisao}`
        : null;
  const taxa = lista.etapa.taxaCentavos !== undefined
    ? formatarMoedaEmCentavos(lista.etapa.taxaCentavos)
    : null;
  const grupos = agruparConvocadosDaLista(lista.convocados);
  const total = lista.convocados.length;
  const corPorAtleta = new Map(
    lista.convocados.map((convocado, indice) => [
      convocado.id,
      CORES_DO_AVATAR[indice % CORES_DO_AVATAR.length] ??
        'bg-carmim-600 text-on-primary',
    ]),
  );
  const resposta =
    disponibilidade === null
      ? null
      : disponibilidade.disponivel
        ? 'Sua resposta registrada: disponível'
        : 'Sua resposta registrada: indisponível';

  return (
    <div className="flex flex-col gap-space-4">
      <section
        className={cx(
          'flex items-center gap-space-4 rounded-xl p-space-5',
          lista.convocado
            ? 'bg-sucesso text-on-sucesso'
            : 'border border-outline bg-surface-container text-on-surface',
        )}
      >
        <div
          aria-hidden="true"
          className={cx(
            'flex h-12 w-12 shrink-0 items-center justify-center rounded-sm',
            lista.convocado
              ? 'bg-on-sucesso/15'
              : 'bg-info-suave text-info',
          )}
        >
          <Icone nome="campaign" className="text-[24px]" />
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="font-headline text-headline-md">
            {lista.convocado ? 'Você foi convocado!' : 'Você não foi convocado'}
          </h2>
          <span
            className={cx(
              'font-body text-body-sm tabular-nums',
              lista.convocado ? 'text-sucesso-suave' : 'text-on-surface-variant',
            )}
          >
            {lista.etapa.titulo}
            {resumo !== null ? ` · ${resumo}` : ''}
          </span>
          {resposta !== null && (
            <span
              role="status"
              className={cx(
                'font-body text-body-sm',
                lista.convocado
                  ? 'text-sucesso-suave'
                  : 'text-on-surface-variant',
              )}
            >
              {resposta}
            </span>
          )}
        </div>
      </section>

      {erro && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          Não foi possível atualizar a lista publicada.{' '}
          <button
            type="button"
            onClick={aoTentarNovamente}
            className="siena-press min-h-[32px] font-label text-label-lg underline"
          >
            Tentar novamente
          </button>
        </p>
      )}
      {carregando && (
        <p role="status" className="sr-only">
          Atualizando a lista publicada…
        </p>
      )}

      <div className="grid grid-cols-2 gap-space-3">
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-outline bg-surface-container-low p-space-3">
          <span className="flex items-center gap-1.5 font-label text-label-sm text-on-surface-variant">
            <Icone nome="schedule" className="text-[16px]" />
            {rotuloDoHorario}
          </span>
          <span className="font-title text-title-lg text-on-surface tabular-nums">
            {horarioExibido ?? 'A confirmar'}
          </span>
        </div>
        <Link
          href="/cobrancas"
          className="siena-press flex min-w-0 flex-col gap-1 rounded-lg border border-outline bg-surface-container-low p-space-3 text-left"
        >
          <span className="flex items-center gap-1.5 font-label text-label-sm text-on-surface-variant">
            <Icone nome="payments" className="text-[16px]" />
            Taxa
          </span>
          <span className="font-title text-title-lg text-on-surface tabular-nums">
            {taxa ?? 'Ver cobranças'}
          </span>
        </Link>
      </div>

      <section aria-label="Convocados da etapa" className="flex flex-col gap-space-2">
        <div className="flex flex-wrap items-end justify-between gap-space-2">
          <h2 className="font-title text-title-lg text-on-surface tabular-nums">
            {total === 1 ? '1 convocado' : `${total} convocados`}
          </h2>
          {textoDaPublicacao !== null && (
            <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
              {textoDaPublicacao}
            </span>
          )}
        </div>

        {total === 0 ? (
          <Card className="flex flex-col gap-space-2">
            <h3 className="font-title text-title-lg text-on-surface">
              Nenhum convocado publicado
            </h3>
            <p className="font-body text-body-lg text-pretty text-on-surface-variant">
              A comissão publicou a lista de {lista.etapa.titulo} sem
              convocados.
            </p>
          </Card>
        ) : (
          <div className="flex flex-col gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4">
            {grupos.map((grupo) => (
              <section
                key={grupo.grupo}
                aria-label={`Grupo ${grupo.rotulo}`}
                className="flex flex-col gap-space-2"
              >
                <h3 className="font-label text-label-sm tracking-wider text-on-surface-variant uppercase">
                  {grupo.rotulo}
                </h3>
                <ul className="flex flex-col">
                  {grupo.convocados.map((convocado) => (
                    <li
                      key={convocado.id}
                      className="flex min-h-[44px] items-center gap-space-3 rounded-sm px-space-3 py-space-1"
                    >
                      <span
                        aria-hidden="true"
                        className={cx(
                          'flex h-10 w-10 shrink-0 items-center justify-center rounded-full font-label text-label-lg',
                          corPorAtleta.get(convocado.id) ??
                            'bg-carmim-600 text-on-primary',
                        )}
                      >
                        {iniciaisDoNome(convocado.nome)}
                      </span>
                      <span className="min-w-0 flex-1 font-title text-title-lg text-on-surface break-words">
                        {convocado.nome}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
