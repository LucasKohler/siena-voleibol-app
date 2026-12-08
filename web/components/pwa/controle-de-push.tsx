'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Botao } from '@/components/ui/botao';
import { Icone } from '@/components/ui/icone';
import {
  ativarPushNoDispositivo,
  avaliarDispositivoAtual,
  desativarPushNoDispositivo,
  desvincularInscricaoNoServidor,
  lerConfiguracaoPush,
  lerInscricaoLocal,
  lerInscricaoPush,
  prepararRegistroDoServiceWorker,
  reconciliarInscricao,
  type EstadoDoDispositivo,
  type ResultadoDaAtivacao,
} from './push';

// Controle de opt-in por instalação usado em A06 e A22 (design D3). Cada
// finalidade só muda o texto e o consentimento enviado:
//
//   - `aprovacao` (A06) autoriza o aviso de aprovação para esta instalação;
//   - `treinos` (A22) inscreve o dispositivo para os lembretes de treino, sem
//     alterar as preferências da conta nem o salvamento do formulário.
//
// O componente nunca pede permissão ao montar. O gesto explícito chama
// `ativarPushNoDispositivo`, que concentra `Notification.requestPermission`
// no início da ativação do usuário. Banners de instalação e ausência de
// suporte apenas informam o estado: A06 e A22 continuam utilizáveis.
//
// A leitura local é distinguida de "não inscrito" e a reconciliação só age
// depois de reler o navegador. Falhas de consulta e de remoção têm uma ação
// própria de nova verificação; uma falha no DELETE explícito mantém a opção
// de repetir a desativação, nunca a ativação.

export type FinalidadeDoPush = 'aprovacao' | 'treinos';

type Fase =
  | 'verificando'
  | EstadoDoDispositivo
  | 'ativando'
  | 'inscrito'
  | 'desativando'
  | 'falha-desativacao'
  | 'negada'
  | 'indisponivel'
  | 'verificacao-pendente'
  | 'incerta'
  | 'erro-ativacao';

function tituloDaFinalidade(finalidade: FinalidadeDoPush): string {
  return finalidade === 'aprovacao'
    ? 'Aviso de aprovação'
    : 'Notificações neste dispositivo';
}

function descricaoDaFinalidade(finalidade: FinalidadeDoPush): string {
  return finalidade === 'aprovacao'
    ? 'Receba um aviso quando a comissão aprovar o seu cadastro.'
    : 'Ative os lembretes de treino neste dispositivo. Esta ação não altera as preferências da conta; a entrega exige a preferência de treino ligada.';
}

function mensagemDaFase(fase: Fase, finalidade: FinalidadeDoPush): string {
  switch (fase) {
    case 'verificando':
      return 'Verificando as notificações neste dispositivo…';
    case 'disponivel':
      return descricaoDaFinalidade(finalidade);
    case 'ativando':
      return 'Ativando as notificações…';
    case 'inscrito':
      return finalidade === 'aprovacao'
        ? 'Notificações ativadas neste dispositivo para o aviso de aprovação.'
        : 'Notificações ativadas neste dispositivo para os lembretes de treino.';
    case 'desativando':
      return 'Desativando as notificações neste dispositivo…';
    case 'falha-desativacao':
      return 'Não foi possível desativar as notificações deste dispositivo agora. Tente novamente.';
    case 'negada':
      return 'A permissão de notificações está bloqueada neste dispositivo. Libere o acesso nas configurações do navegador e tente de novo.';
    case 'ios-instalar':
      return 'No iPhone ou iPad, instale o app na Tela de Início para ativar as notificações.';
    case 'ios-desatualizado':
      return 'Atualize o iOS para a versão 16.4 ou mais recente para ativar as notificações.';
    case 'sem-suporte':
      return 'Este navegador não oferece notificações push. Você continua usando esta tela normalmente.';
    case 'indisponivel':
      return 'As notificações estão indisponíveis no momento. Você continua usando esta tela normalmente.';
    case 'verificacao-pendente':
      return 'Não foi possível verificar as notificações deste dispositivo agora. Tente novamente; a conta continua intacta.';
    case 'incerta':
      return 'Não foi possível confirmar a inscrição agora. Tente novamente; a inscrição deste dispositivo foi preservada.';
    default:
      return 'Não foi possível concluir a ação de notificações agora. Tente novamente.';
  }
}

function faseDoResultado(resultado: ResultadoDaAtivacao): Fase {
  switch (resultado) {
    case 'inscrito':
      return 'inscrito';
    case 'negada':
      return 'negada';
    case 'dispensado':
      // O prompt foi fechado sem escolha: não é bloqueio. O estado volta a
      // oferecer o gesto de ativação para uma nova tentativa.
      return 'disponivel';
    case 'sem-suporte':
      return 'sem-suporte';
    case 'incerta':
      return 'incerta';
    default:
      return 'erro-ativacao';
  }
}

export function ControleDePush({
  finalidade,
  className,
}: {
  finalidade: FinalidadeDoPush;
  className?: string;
}) {
  const [fase, setFase] = useState<Fase>('verificando');
  const [revogavel, setRevogavel] = useState(false);
  const chavePublica = useRef<string | null>(null);
  const registroPreparado = useRef<ServiceWorkerRegistration | null>(null);
  const montado = useRef(true);
  const consultaAtual = useRef(0);

  const verificar = useCallback(async () => {
    const consulta = ++consultaAtual.current;
    const continua = () =>
      montado.current && consultaAtual.current === consulta;

    // Suporte, instalação e configuração são conferidos antes de qualquer
    // permissão. Nada aqui pede permissão ao navegador.
    const estadoDoDispositivo = avaliarDispositivoAtual();
    if (estadoDoDispositivo !== 'disponivel') {
      if (continua()) {
        setFase(estadoDoDispositivo);
      }
      return;
    }

    const configuracao = await lerConfiguracaoPush();
    if (!continua()) {
      return;
    }
    if (configuracao === null) {
      setFase('indisponivel');
      return;
    }
    chavePublica.current = configuracao;

    const registro = await prepararRegistroDoServiceWorker();
    if (!continua()) {
      return;
    }
    if (registro === null) {
      setFase('indisponivel');
      return;
    }
    registroPreparado.current = registro;

    const leituraLocal = await lerInscricaoLocal(registro);
    if (!continua()) {
      return;
    }
    if (leituraLocal.estado === 'erro') {
      // Erro de leitura não prova que o navegador perdeu a inscrição: a
      // conta fica intacta e a pessoa pode repetir a consulta.
      setFase('verificacao-pendente');
      return;
    }
    let temInscricaoLocal = leituraLocal.inscricao !== null;

    const inscritoNoServidorLido = await lerInscricaoPush();
    if (!continua()) {
      return;
    }
    if (inscritoNoServidorLido === null) {
      setFase('verificacao-pendente');
      return;
    }
    let inscritoNoServidor = inscritoNoServidorLido;

    // Só reconcilia quando a leitura foi confirmada como "sem inscrição".
    // A própria reconciliação relê o navegador antes do DELETE no servidor.
    if (inscritoNoServidor && !temInscricaoLocal) {
      const resultado = await reconciliarInscricao({
        lerLocal: () => lerInscricaoLocal(registro),
        removerNoServidor: desvincularInscricaoNoServidor,
      });
      if (!continua()) {
        return;
      }
      if (
        resultado === 'falha-de-leitura' ||
        resultado === 'falha-de-remocao'
      ) {
        // A conta não é anunciada como inativa: só a verificação pode ser
        // repetida, sem PUT automático.
        setFase('verificacao-pendente');
        return;
      }
      if (resultado === 'reconciliado') {
        inscritoNoServidor = false;
      } else {
        // Outra leitura encontrou a inscrição: o vínculo atual permanece.
        temInscricaoLocal = true;
      }
    }

    setRevogavel(inscritoNoServidor || temInscricaoLocal);

    // Permissão bloqueada prevalece sobre uma inscrição antiga, mas uma
    // inscrição revogável ainda pode ser desativada abaixo.
    if (globalThis.Notification.permission === 'denied') {
      setFase('negada');
      return;
    }
    if (inscritoNoServidor && temInscricaoLocal) {
      setFase('inscrito');
      return;
    }
    setFase('disponivel');
  }, []);

  useEffect(() => {
    let ativo = true;
    montado.current = true;
    // A consulta inicial começa em um microtask: o efeito não publica estado
    // de forma síncrona, e o cancelamento local cobre o duplo efeito do
    // StrictMode sem interromper a consulta seguinte.
    void Promise.resolve().then(() => {
      if (ativo) {
        void verificar();
      }
    });
    return () => {
      ativo = false;
      montado.current = false;
      consultaAtual.current += 1;
    };
  }, [verificar]);

  function aoVerificar() {
    if (fase !== 'verificacao-pendente') {
      return;
    }
    setFase('verificando');
    void verificar();
  }

  async function aoAtivar() {
    if (fase === 'ativando' || fase === 'desativando') {
      return;
    }
    const chave = chavePublica.current;
    const registro = registroPreparado.current;
    if (chave === null || registro === null) {
      setFase('verificacao-pendente');
      return;
    }
    setFase('ativando');
    const resultado = await ativarPushNoDispositivo({
      chavePublica: chave,
      aprovacao: finalidade === 'aprovacao',
      registro,
    });
    if (!montado.current) {
      return;
    }
    if (resultado === 'inscrito' || resultado === 'incerta') {
      setRevogavel(true);
    }
    setFase(faseDoResultado(resultado));
  }

  async function aoDesativar() {
    if (fase === 'ativando' || fase === 'desativando') {
      return;
    }
    setFase('desativando');
    const resultado = await desativarPushNoDispositivo(
      registroPreparado.current,
    );
    if (!montado.current) {
      return;
    }
    if (resultado === 'desativado') {
      setRevogavel(false);
      // Depois do DELETE e do unsubscribe, a apresentação volta a olhar a
      // permissão atual.
      setFase(
        globalThis.Notification.permission === 'denied'
          ? 'negada'
          : 'disponivel',
      );
      return;
    }
    // O próximo clique continua sendo de desativação; nunca cai em ativar.
    setFase('falha-desativacao');
  }

  const podeAtivar =
    fase === 'disponivel' ||
    fase === 'erro-ativacao' ||
    fase === 'incerta' ||
    fase === 'ativando';
  const podeDesativar =
    fase === 'desativando' ||
    fase === 'inscrito' ||
    fase === 'falha-desativacao' ||
    (fase === 'incerta' && revogavel) ||
    (fase === 'negada' && revogavel);
  const podeVerificar = fase === 'verificacao-pendente';
  const emAndamento = fase === 'ativando' || fase === 'desativando';

  return (
    <section
      aria-labelledby={`push-${finalidade}`}
      className={`flex flex-col gap-space-2 ${className ?? ''}`.trim()}
    >
      <h2
        id={`push-${finalidade}`}
        className="font-label text-label-sm uppercase text-on-surface-variant"
      >
        {tituloDaFinalidade(finalidade)}
      </h2>
      <div className="flex flex-col gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4">
        <div className="flex items-start gap-space-2">
          <Icone
            nome={fase === 'inscrito' ? 'notifications_active' : 'notifications'}
            className="text-[20px] text-carmim-600"
          />
          <p
            role="status"
            aria-live="polite"
            className="font-body text-body-sm text-on-surface-variant text-pretty"
          >
            {mensagemDaFase(fase, finalidade)}
          </p>
        </div>

        {podeVerificar && (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoVerificar}
            className="w-full rounded"
          >
            Verificar novamente
          </Botao>
        )}

        {podeAtivar && (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoAtivar}
            carregando={fase === 'ativando'}
            disabled={emAndamento}
            className="w-full rounded"
          >
            {fase === 'erro-ativacao' || fase === 'incerta'
              ? 'Tentar novamente'
              : 'Ativar notificações'}
          </Botao>
        )}

        {podeDesativar && (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoDesativar}
            carregando={fase === 'desativando'}
            disabled={emAndamento}
            className="w-full rounded"
          >
            {fase === 'falha-desativacao'
              ? 'Tentar desativar novamente'
              : 'Desativar neste dispositivo'}
          </Botao>
        )}
      </div>
    </section>
  );
}
