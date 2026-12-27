'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  chaveDaCategoriaDoAdmin,
  useCategoriaDoAdmin,
} from '@/components/admin/categoria-compartilhada';
import { useAdminId } from '@/components/admin/contexto-admin';
import {
  lerLinhasDoPainel,
  type LinhaDoPainel,
} from '@/components/admin/painel-api';
import { SeletorDeCategoria } from '@/components/admin/seletor-de-categoria';
import { SinoDeNotificacoes } from '@/components/notificacoes/sino-de-notificacoes';
import { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';

// B02 · Fila de cadastros, conforme screens/b02-admin-cadastros/
// AdminCadastros.html e D5/D7. A página cliente lê a fila real em
// GET /api/admin/cadastros?status=pending_approval, de mesma origem e sem
// cache, e o grupo /admin já garantiu que a sessão é de um admin ativo. A API
// continua sendo a autoridade: 401 volta ao login, 403 apresenta o bloqueio
// sem dados e a fila só mostra pendências. As decisões de revisão confirmam a
// revisão exibida na ficha e, em conflito, pedem a atualização antes de uma
// nova tentativa. A área de gestão de contas recusadas usa o mesmo caminho
// com ?status=rejected e permite liberar a conta na categoria confirmada.
//
// No contexto do painel (?category_id=<id>), B02 usa a categoria compartilhada
// com B01 (D6): mostra o mesmo seletor, consulta a fila com o recorte e
// acompanha a troca feita em outra aba pelo evento storage. Respostas atrasadas
// da categoria anterior são descartadas. Sem o parâmetro, a consulta de
// pendentes sem filtro e a gestão de recusados continuam como antes.

const FILTRO_DA_FILA = 'pending_approval';
const FILTRO_DOS_RECUSADOS = 'rejected';

type CadastroDaFila = {
  user_id: string;
  name: string;
  birth_date: string;
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
  category_id: string;
  category_name: string;
  status: string;
  revision: number;
  submitted_at: string;
  rejection_reason?: string | null;
};

type RespostaDaFila = {
  filter?: string;
  total?: number;
  registrations?: CadastroDaFila[];
};

type Categoria = {
  id: string;
  name: string;
  gender: string;
  level: string;
  sort_order: number;
};

type RespostaDoCatalogo = {
  categories?: Categoria[];
};

type AcaoDeRevisao = 'aprovar' | 'alterar' | 'recusar' | 'liberar';

type Aba = 'pendentes' | 'recusadas';

type Tela = 'carregando' | 'fila' | 'restrito' | 'sessao' | 'erro';

// O atendimento de A20 localiza a conta por e-mail ou telefone e pode emitir o
// link tanto para uma pendência quanto para uma conta recusada ou ativa.
type AlvoDeRecuperacao = {
  user_id: string;
  name: string;
  status: string;
};

type ContaLocalizada = {
  user_id: string;
  name: string;
  status: string;
};

const CORES_DO_AVATAR = [
  'bg-avatar-roxo text-on-primary',
  'bg-atencao text-on-atencao',
  'bg-avatar-petroleo text-on-primary',
  'bg-carmim-600 text-on-primary',
];

const TITULOS_DA_ACAO: Record<AcaoDeRevisao, string> = {
  aprovar: 'Aprovar cadastro',
  alterar: 'Alterar categoria',
  recusar: 'Recusar cadastro',
  liberar: 'Liberar conta',
};

const ROTULOS_DE_STATUS: Record<string, string> = {
  active: 'Conta ativa',
  pending_approval: 'Aguardando aprovação',
  rejected: 'Conta recusada',
};

function classesDoSeloDeStatus(status: string): string {
  switch (status) {
    case 'active':
      return 'bg-sucesso-suave text-sucesso';
    case 'pending_approval':
      return 'bg-atencao-suave text-atencao';
    case 'rejected':
      return 'bg-carmim-100 text-carmim-800';
    default:
      return 'bg-surface-container-low text-on-surface-variant';
  }
}

// Selo compacto de status usado nos cartões, na busca de A20 e na revisão de
// recuperação, com o par sucesso/atenção/carmim do design system.
function SeloDeStatus({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex w-fit items-center rounded-full px-space-2 py-space-1 font-label text-[11px] font-bold leading-none ${classesDoSeloDeStatus(status)}`}
    >
      {ROTULOS_DE_STATUS[status] ?? status}
    </span>
  );
}

function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) {
    return '?';
  }
  const primeira = partes[0][0] ?? '';
  const ultima = partes.length > 1 ? (partes[partes.length - 1][0] ?? '') : '';
  return `${primeira}${ultima}`.toUpperCase();
}

function corDoAvatar(nome: string): string {
  const soma = Array.from(nome).reduce((total, letra) => total + letra.codePointAt(0)!, 0);
  return CORES_DO_AVATAR[soma % CORES_DO_AVATAR.length];
}

function idadeEmAnos(nascimento: string): number | null {
  const data = new Date(`${nascimento}T00:00:00Z`);
  if (Number.isNaN(data.getTime())) {
    return null;
  }
  const agora = new Date();
  let idade = agora.getUTCFullYear() - data.getUTCFullYear();
  const aindaNaoFezAniversario =
    agora.getUTCMonth() < data.getUTCMonth() ||
    (agora.getUTCMonth() === data.getUTCMonth() && agora.getUTCDate() < data.getUTCDate());
  if (aindaNaoFezAniversario) {
    idade -= 1;
  }
  return idade >= 0 ? idade : null;
}

function tempoDesdeEnvio(enviadoEm: string): string {
  const instante = new Date(enviadoEm);
  if (Number.isNaN(instante.getTime())) {
    return 'recém-enviado';
  }
  const minutos = Math.max(0, Math.floor((Date.now() - instante.getTime()) / 60000));
  if (minutos < 1) {
    return 'agora';
  }
  if (minutos < 60) {
    return `há ${minutos}min`;
  }
  const horas = Math.floor(minutos / 60);
  if (horas < 24) {
    return `há ${horas}h`;
  }
  const dias = Math.floor(horas / 24);
  return dias === 1 ? 'ontem' : `há ${dias} dias`;
}

function resumoDoAtleta(cadastro: CadastroDaFila): string {
  const posicoes = [cadastro.primary_position, cadastro.secondary_position]
    .filter((posicao): posicao is string => typeof posicao === 'string' && posicao !== '')
    .join(' · ');
  const idade = idadeEmAnos(cadastro.birth_date);
  if (idade === null) {
    return posicoes;
  }
  return posicoes === '' ? `${idade} anos` : `${posicoes} · ${idade} anos`;
}

function ConteudoDaFila() {
  const naoLidas = useContagemDeNaoLidas();
  const router = useRouter();
  const parametrosDaUrl = useSearchParams();
  const adminId = useAdminId();
  const categoriaDaUrl = parametrosDaUrl.get('category_id');
  const emContextoDoPainel = parametrosDaUrl.has('category_id');
  const [tela, setTela] = useState<Tela>('carregando');
  const [aba, setAba] = useState<Aba>('pendentes');
  // A fila guarda o recorte que originou a resposta. Os dados visíveis são
  // derivados da categoria atual, então uma troca de categoria esconde a lista
  // anterior sem precisar de setState síncrono no efeito de consulta.
  const [respostaDaFila, setRespostaDaFila] = useState<{
    categoria: string | null;
    registrations: CadastroDaFila[];
  } | null>(null);
  const [erroDaFila, setErroDaFila] = useState<{
    categoria: string | null;
  } | null>(null);
  const [recusados, setRecusados] = useState<CadastroDaFila[]>([]);
  const [recusadosCarregados, setRecusadosCarregados] = useState(false);
  const [recarregandoRecusados, setRecarregandoRecusados] = useState(false);
  const [erroDosRecusados, setErroDosRecusados] = useState<string | null>(null);
  const [tentativaDosRecusados, setTentativaDosRecusados] = useState(0);
  const [acao, setAcao] = useState<{
    tipo: AcaoDeRevisao;
    cadastro: CadastroDaFila;
    categoria: string | null;
  } | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [carregandoCategorias, setCarregandoCategorias] = useState(false);
  const [erroDoCatalogo, setErroDoCatalogo] = useState<string | null>(null);
  const [tentativaDoCatalogo, setTentativaDoCatalogo] = useState(0);
  const [categoriaEscolhida, setCategoriaEscolhida] = useState('');
  const [motivoDaRecusa, setMotivoDaRecusa] = useState('');
  const [decidindo, setDecidindo] = useState(false);
  const [erroDaDecisao, setErroDaDecisao] = useState<string | null>(null);
  const [conflitoDaFicha, setConflitoDaFicha] = useState<string | null>(null);
  // A revisão desatualizada pertence à aba em que o conflito aconteceu. Cada
  // aba só é liberada pela própria releitura bem-sucedida; a outra continua
  // utilizável com os dados que já carregou.
  const [fichaDesatualizada, setFichaDesatualizada] = useState<{
    categoria: string | null;
  } | null>(null);
  const [fichaRecusadaDesatualizada, setFichaRecusadaDesatualizada] =
    useState(false);
  const [recarregando, setRecarregando] = useState(false);
  const [recuperacao, setRecuperacao] = useState<AlvoDeRecuperacao | null>(
    null,
  );
  const [gerandoLink, setGerandoLink] = useState(false);
  const [erroDaRecuperacao, setErroDaRecuperacao] = useState<string | null>(
    null,
  );
  const [linkDeRecuperacao, setLinkDeRecuperacao] = useState('');
  const [linkCopiado, setLinkCopiado] = useState<
    'copiado' | 'manual' | null
  >(null);
  const linkDeRecuperacaoRef = useRef<HTMLInputElement>(null);
  const pedidoDeRecuperacao = useRef(0);
  const [identificadorDaBusca, setIdentificadorDaBusca] = useState('');
  const [buscandoConta, setBuscandoConta] = useState(false);
  const [resultadoDaBusca, setResultadoDaBusca] =
    useState<ContaLocalizada | null>(null);
  const [erroDaBusca, setErroDaBusca] = useState<string | null>(null);
  // O contexto do painel usa a mesma categoria compartilhada com B01. A
  // consulta de /api/admin/painel fornece o catálogo e as contagens do seletor
  // sem duplicar a regra de contagem no cliente.
  const [respostaDoPainel, setRespostaDoPainel] = useState<
    LinhaDoPainel[] | null
  >(null);
  const [tentativaDoPainel, setTentativaDoPainel] = useState(0);
  const pedidoDoPainel = useRef(0);
  const pedidoDaFila = useRef(0);
  // Fora do contexto do painel não há catálogo nem contagens: a resposta é
  // ignorada na derivação sem apagar o estado carregado em outra navegação.
  const linhasDoPainel = useMemo(
    () => (emContextoDoPainel ? (respostaDoPainel ?? []) : []),
    [emContextoDoPainel, respostaDoPainel],
  );
  const categoriasDoPainel = useMemo(
    () =>
      linhasDoPainel.map((linha) => ({
        id: linha.id,
        nome: linha.nome,
      })),
    [linhasDoPainel],
  );
  const categoriasDoPainelComContagem = useMemo(
    () =>
      linhasDoPainel.map((linha) => ({
        id: linha.id,
        nome: linha.nome,
        atletasAtivos: linha.atletasAtivos,
        pendentes: linha.pendingTotal,
      })),
    [linhasDoPainel],
  );
  const {
    categoriaId: categoriaDoPainel,
    pronta: categoriaDoPainelPronta,
    selecionar: selecionarCategoriaDoPainel,
  } = useCategoriaDoAdmin({
    adminId,
    categorias: categoriasDoPainel,
    inicial: categoriaDaUrl,
  });
  // Fora do contexto do painel a consulta continua sem recorte, mesmo que a
  // conta já tenha uma preferência gravada para B01.
  const categoriaDaFila = emContextoDoPainel ? categoriaDoPainel : null;
  // A lista e os avisos pertencem ao recorte que os produziu. Trocar de
  // categoria (inclusive por outra aba) já os esconde na renderização, sem
  // precisar limpar estado dentro do efeito de consulta.
  const respostaDaFilaDaCategoria =
    respostaDaFila !== null && respostaDaFila.categoria === categoriaDaFila
      ? respostaDaFila
      : null;
  const cadastros = respostaDaFilaDaCategoria?.registrations ?? [];
  const erroDaFilaDaCategoria =
    erroDaFila !== null && erroDaFila.categoria === categoriaDaFila;
  const fichaPendenteDesatualizada =
    fichaDesatualizada !== null &&
    fichaDesatualizada.categoria === categoriaDaFila;
  const acaoVisivel =
    acao !== null &&
    (acao.tipo === 'liberar' || acao.categoria === categoriaDaFila)
      ? acao
      : null;
  const categoriaValida = categorias.some(
    (categoria) => categoria.id === categoriaEscolhida,
  );
  const desatualizadaDaAba =
    aba === 'pendentes'
      ? fichaPendenteDesatualizada
      : fichaRecusadaDesatualizada;
  const recarregandoDaAba =
    aba === 'pendentes' ? recarregando : recarregandoRecusados;

  // No contexto do painel, o catálogo e as contagens do seletor vêm da mesma
  // consulta agregada de B01. A tela não repete a contagem: apenas exibe o
  // recorte autorizado pela API para escolher a categoria da fila.
  useEffect(() => {
    if (!emContextoDoPainel) {
      pedidoDoPainel.current += 1;
      return;
    }

    let ativo = true;
    const pedido = pedidoDoPainel.current + 1;
    pedidoDoPainel.current = pedido;

    async function carregarPainel() {
      try {
        const resposta = await fetch('/api/admin/painel', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo || pedido !== pedidoDoPainel.current) {
          return;
        }
        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        if (resposta.status === 403) {
          setTela('restrito');
          return;
        }
        if (!resposta.ok) {
          setTela('erro');
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as unknown;
        if (!ativo || pedido !== pedidoDoPainel.current) {
          return;
        }
        const lidas = lerLinhasDoPainel(dados);
        if (lidas === null) {
          setTela('erro');
          return;
        }
        setRespostaDoPainel(lidas);
      } catch {
        if (ativo && pedido === pedidoDoPainel.current) {
          setTela('erro');
        }
      }
    }

    void carregarPainel();
    return () => {
      ativo = false;
    };
    // A releitura acontece na retentativa da tela; o router não entra nas
    // dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emContextoDoPainel, tentativaDoPainel]);

  useEffect(() => {
    // A consulta de pendentes só roda na aba correspondente. A área de contas
    // recusadas mantém a própria consulta e não é interrompida por uma troca de
    // categoria feita em outra aba; ao voltar, a fila é relida com a seleção
    // atual.
    if (aba !== 'pendentes') {
      return;
    }

    // A fila do painel só parte de uma categoria validada pelo catálogo. Antes
    // disso a tela continua carregando e nenhum recorte provisório é pedido.
    if (
      emContextoDoPainel &&
      (!categoriaDoPainelPronta || categoriaDaFila === null)
    ) {
      return;
    }

    let ativo = true;
    const pedido = pedidoDaFila.current + 1;
    pedidoDaFila.current = pedido;
    const vigente = () => ativo && pedido === pedidoDaFila.current;

    async function carregar() {
      // A falha é da fila de pendentes, não da página inteira: a tela continua
      // na fila para manter as abas, Buscar conta e a recuperação acessíveis.
      // Estados terminais de sessão e permissão continuam prevalecendo.
      function registrarFalha() {
        setErroDaFila({ categoria: categoriaDaFila });
        setTela((atual) =>
          atual === 'sessao' || atual === 'restrito' ? atual : 'fila',
        );
      }

      try {
        const parametros = new URLSearchParams({ status: FILTRO_DA_FILA });
        if (categoriaDaFila !== null) {
          parametros.set('category_id', categoriaDaFila);
        }
        const resposta = await fetch(
          `/api/admin/cadastros?${parametros.toString()}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
        if (!vigente()) {
          return;
        }

        // Sessão recusada: nenhum dado de conta é renderizado e o admin
        // volta ao login para autenticar de novo.
        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        // Sessão válida sem permissão: a tela apresenta o bloqueio sem
        // exibir a fila nem sugerir que há uma sessão administrativa.
        if (resposta.status === 403) {
          setTela('restrito');
          return;
        }
        if (!resposta.ok) {
          registrarFalha();
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as
          | RespostaDaFila
          | null;
        if (!vigente()) {
          return;
        }
        if (dados === null || !Array.isArray(dados.registrations)) {
          registrarFalha();
          return;
        }
        // O recorte devolvido precisa continuar sendo o da categoria atual:
        // uma resposta atrasada ou inconsistente não pinta a fila de outra
        // categoria, mesmo que o pedido tenha partido desta aba.
        if (
          categoriaDaFila !== null &&
          dados.registrations.some(
            (cadastro) => cadastro.category_id !== categoriaDaFila,
          )
        ) {
          registrarFalha();
          return;
        }

        setRespostaDaFila({
          categoria: categoriaDaFila,
          registrations: dados.registrations,
        });
        setErroDaFila(null);
        setTela('fila');
        setFichaDesatualizada(null);
      } catch {
        if (vigente()) {
          registrarFalha();
        }
      } finally {
        if (pedido === pedidoDaFila.current) {
          setRecarregando(false);
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // A releitura acontece pelo botão "Tentar novamente", depois de cada
    // decisão confirmada e quando a categoria compartilhada muda; o router
    // não entra nas dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    aba,
    tentativa,
    emContextoDoPainel,
    categoriaDoPainelPronta,
    categoriaDaFila,
  ]);

  // Uma troca de recorte vinda de outra aba invalida definitivamente a ficha
  // de pendentes aberta, inclusive quando a seleção volta à categoria anterior
  // (A → B → A). A liberação de recusadas não pertence ao recorte e continua
  // aberta. O evento storage é o mesmo canal que sincroniza a seleção em B01 e
  // B02; ele não dispara na própria aba, então a troca local tem o seu próprio
  // caminho em selecionarCategoriaDaFila.
  useEffect(() => {
    if (!emContextoDoPainel || adminId === null) {
      return;
    }
    const chave = chaveDaCategoriaDoAdmin(adminId);
    function aoMudarCategoriaEmOutraAba(evento: StorageEvent) {
      if (evento.key !== null && evento.key !== chave) {
        return;
      }
      setAcao((atual) =>
        atual !== null && atual.tipo !== 'liberar' ? null : atual,
      );
      setFichaDesatualizada(null);
      setErroDaFila(null);
    }
    window.addEventListener('storage', aoMudarCategoriaEmOutraAba);
    return () => {
      window.removeEventListener('storage', aoMudarCategoriaEmOutraAba);
    };
  }, [adminId, emContextoDoPainel]);

  // A área de contas recusadas usa o mesmo caminho da fila com o filtro
  // "rejected". A consulta só acontece na aba correspondente e é refeita
  // depois de uma liberação confirmada. As respostas de sessão e permissão
  // seguem a mesma autoridade da fila de pendências.
  useEffect(() => {
    if (aba !== 'recusadas') {
      return;
    }

    let ativo = true;

    async function carregarRecusados() {
      try {
        const resposta = await fetch(
          `/api/admin/cadastros?status=${FILTRO_DOS_RECUSADOS}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
        if (!ativo) {
          return;
        }
        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        if (resposta.status === 403) {
          setTela('restrito');
          return;
        }
        if (!resposta.ok) {
          setErroDosRecusados(
            'Não foi possível carregar as contas recusadas.',
          );
          // A aba de recusadas é independente da fila de pendentes: uma
          // leitura concluída libera a tela mesmo que a outra consulta tenha
          // sido interrompida por uma troca de aba. Estados terminais de
          // sessão continuam prevalecendo.
          setTela((atual) =>
            atual === 'sessao' || atual === 'restrito' ? atual : 'fila',
          );
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as
          | RespostaDaFila
          | null;
        if (!ativo) {
          return;
        }
        if (dados === null || !Array.isArray(dados.registrations)) {
          setErroDosRecusados(
            'Não foi possível carregar as contas recusadas.',
          );
          setTela((atual) =>
            atual === 'sessao' || atual === 'restrito' ? atual : 'fila',
          );
          return;
        }
        setRecusados(dados.registrations);
        setErroDosRecusados(null);
        // Só uma leitura bem-sucedida libera a aba e autoriza o vazio.
        setRecusadosCarregados(true);
        setFichaRecusadaDesatualizada(false);
        setTela((atual) =>
          atual === 'sessao' || atual === 'restrito' ? atual : 'fila',
        );
      } catch {
        if (ativo) {
          setErroDosRecusados(
            'Não foi possível carregar as contas recusadas.',
          );
          setTela((atual) =>
            atual === 'sessao' || atual === 'restrito' ? atual : 'fila',
          );
        }
      } finally {
        if (ativo) {
          setRecarregandoRecusados(false);
        }
      }
    }

    void carregarRecusados();
    return () => {
      ativo = false;
    };
    // A releitura acontece ao abrir a aba, pelo botão de nova tentativa e
    // depois de cada liberação confirmada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aba, tentativaDosRecusados]);

  // A alteração de categoria e a liberação de conta leem o catálogo real, a
  // mesma fonte de A05. A consulta só acontece enquanto a revisão
  // correspondente está aberta.
  useEffect(() => {
    if (acaoVisivel?.tipo !== 'alterar' && acaoVisivel?.tipo !== 'liberar') {
      return;
    }

    let ativo = true;

    async function carregarCategorias() {
      try {
        const resposta = await fetch('/api/cadastro/categorias', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo) {
          return;
        }
        if (!resposta.ok) {
          setErroDoCatalogo('Não foi possível carregar o catálogo de categorias.');
          return;
        }
        const dados = (await resposta.json().catch(() => null)) as
          | RespostaDoCatalogo
          | null;
        if (!ativo) {
          return;
        }
        if (dados === null || !Array.isArray(dados.categories)) {
          setErroDoCatalogo('Não foi possível carregar o catálogo de categorias.');
          return;
        }
        setCategorias(dados.categories);
      } catch {
        if (ativo) {
          setErroDoCatalogo('Não foi possível carregar o catálogo de categorias.');
        }
      } finally {
        if (ativo) {
          setCarregandoCategorias(false);
        }
      }
    }

    void carregarCategorias();
    return () => {
      ativo = false;
    };
  }, [acaoVisivel, tentativaDoCatalogo]);

  function tentarNovamente() {
    setRespostaDaFila(null);
    setErroDaFila(null);
    setFichaDesatualizada(null);
    setTela('carregando');
    setRecarregando(true);
    setTentativa((valor) => valor + 1);
    if (emContextoDoPainel) {
      setTentativaDoPainel((valor) => valor + 1);
    }
  }

  function abrirRevisao(tipo: AcaoDeRevisao, cadastro: CadastroDaFila) {
    // O bloqueio é da aba ativa. Um conflito em recusadas não impede abrir a
    // ficha de pendentes, e vice-versa.
    if (recarregandoDaAba || desatualizadaDaAba) {
      return;
    }
    setErroDaDecisao(null);
    setConflitoDaFicha(null);
    setErroDoCatalogo(null);
    setCarregandoCategorias(tipo === 'alterar' || tipo === 'liberar');
    setCategorias([]);
    setCategoriaEscolhida(cadastro.category_id);
    setMotivoDaRecusa('');
    setAcao({ tipo, cadastro, categoria: categoriaDaFila });
  }

  function fecharRevisao() {
    setAcao(null);
  }

  function trocarAba(nova: Aba) {
    if (nova === aba) {
      return;
    }
    setAba(nova);
    setAcao(null);
    setConflitoDaFicha(null);
    setErroDaDecisao(null);
    if (nova === 'recusadas') {
      setRecarregandoRecusados(true);
      setErroDosRecusados(null);
    } else {
      // Abrir Pendentes sempre inicia uma leitura nova. O aviso da tentativa
      // anterior não pode permanecer durante a consulta: ele ocuparia o lugar
      // do carregamento e, se a nova leitura falhasse, esconderia as abas,
      // Buscar conta e a recuperação.
      setErroDaFila(null);
      if (
        cadastros.length === 0 &&
        (!emContextoDoPainel || categoriaDoPainelPronta)
      ) {
        // Ao voltar para a fila sem dados (por exemplo, a primeira leitura foi
        // interrompida pela troca de aba), não mostre um vazio falso enquanto a
        // consulta é refeita. Sem o catálogo do painel pronto, a tela continua
        // no erro/retentativa em vez de ficar presa em "Carregando".
        setTela('carregando');
      }
    }
  }

  // A troca local também invalida a ficha pendente na hora. Só a liberação de
  // recusadas sobrevive ao recorte, porque ela não depende da categoria da
  // fila de pendentes.
  function selecionarCategoriaDaFila(categoriaId: string) {
    if (categoriaId !== categoriaDaFila) {
      setAcao((atual) =>
        atual !== null && atual.tipo !== 'liberar' ? null : atual,
      );
      setFichaDesatualizada(null);
      setErroDaFila(null);
    }
    selecionarCategoriaDoPainel(categoriaId);
  }

  // Depois de um conflito a ficha é relida antes de uma nova decisão: nenhuma
  // requisição de decisão é repetida automaticamente e a lista antiga fica
  // bloqueada enquanto a leitura nova não chega.
  function atualizarFicha() {
    setAcao(null);
    setConflitoDaFicha(null);
    setErroDaDecisao(null);
    // Relê só a aba afetada; o bloqueio continua até a resposta bem-sucedida.
    if (aba === 'pendentes') {
      setFichaDesatualizada(null);
      setRecarregando(true);
      setTentativa((valor) => valor + 1);
    } else {
      setRecarregandoRecusados(true);
      setTentativaDosRecusados((valor) => valor + 1);
    }
  }

  function tentarCarregarCategorias() {
    setErroDoCatalogo(null);
    setCarregandoCategorias(true);
    setTentativaDoCatalogo((valor) => valor + 1);
  }

  function tentarNovamenteRecusados() {
    setErroDosRecusados(null);
    setRecarregandoRecusados(true);
    setTentativaDosRecusados((valor) => valor + 1);
  }

  function limparRecuperacao() {
    // Invalida uma emissão em andamento: uma resposta atrasada não reabre um
    // link que o atendimento já fechou nem guarda o segredo na tela.
    pedidoDeRecuperacao.current += 1;
    setRecuperacao(null);
    setErroDaRecuperacao(null);
    setLinkDeRecuperacao('');
    setLinkCopiado(null);
    setGerandoLink(false);
  }

  function abrirRecuperacao(cadastro: AlvoDeRecuperacao) {
    pedidoDeRecuperacao.current += 1;
    setErroDaRecuperacao(null);
    setLinkDeRecuperacao('');
    setLinkCopiado(null);
    setRecuperacao(cadastro);
  }

  function fecharRecuperacao() {
    limparRecuperacao();
  }

  // A entrega é manual: a emissão só devolve a URL para o atendimento copiar e
  // entregar ao titular. Nenhum envio automático de e-mail ou WhatsApp parte
  // do app, como D4 exige.
  async function gerarLinkDeRecuperacao() {
    if (recuperacao === null || gerandoLink) {
      return;
    }

    const pedido = pedidoDeRecuperacao.current;
    setGerandoLink(true);
    setErroDaRecuperacao(null);
    // A reemissão invalida o link anterior no servidor; ele não pode continuar
    // visível enquanto o substituto é gerado.
    setLinkDeRecuperacao('');
    setLinkCopiado(null);
    try {
      const resposta = await fetch(
        `/api/admin/cadastros/${recuperacao.user_id}/recuperacao`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );

      if (resposta.status === 401) {
        limparRecuperacao();
        setTela('sessao');
        router.replace('/login');
        return;
      }
      if (resposta.status === 403) {
        limparRecuperacao();
        setTela('restrito');
        return;
      }
      if (pedido !== pedidoDeRecuperacao.current) {
        return;
      }
      if (!resposta.ok) {
        setErroDaRecuperacao(
          'Não foi possível gerar o link de recuperação. Tente novamente.',
        );
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as {
        url?: string;
      } | null;
      if (pedido !== pedidoDeRecuperacao.current) {
        return;
      }
      if (dados === null || typeof dados.url !== 'string' || dados.url === '') {
        setErroDaRecuperacao(
          'Não foi possível gerar o link de recuperação. Tente novamente.',
        );
        return;
      }
      setLinkDeRecuperacao(dados.url);
    } catch {
      if (pedido === pedidoDeRecuperacao.current) {
        setErroDaRecuperacao(
          'Não foi possível gerar o link de recuperação. Tente novamente.',
        );
      }
    } finally {
      if (pedido === pedidoDeRecuperacao.current) {
        setGerandoLink(false);
      }
    }
  }

  // Copia o link para a entrega manual. Sem a API de área de transferência, o
  // campo somente leitura é selecionado para a cópia manual.
  async function copiarLinkDeRecuperacao() {
    if (linkDeRecuperacao === '') {
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(linkDeRecuperacao);
        setLinkCopiado('copiado');
        return;
      }
    } catch {
      // Segue para o fallback do campo somente leitura.
    }
    linkDeRecuperacaoRef.current?.focus();
    linkDeRecuperacaoRef.current?.select();
    setLinkCopiado('manual');
  }

  // A busca localiza a conta pelo identificador exato e normalizado, inclusive
  // uma conta ativa, para o atendimento verificar a identidade do titular antes
  // de emitir o acesso de A20.
  async function buscarConta(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (buscandoConta || identificadorDaBusca.trim() === '') {
      return;
    }

    setBuscandoConta(true);
    setErroDaBusca(null);
    setResultadoDaBusca(null);
    try {
      const resposta = await fetch('/api/admin/contas/buscar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: identificadorDaBusca.trim() }),
        cache: 'no-store',
        credentials: 'same-origin',
      });

      if (resposta.status === 401) {
        limparRecuperacao();
        setTela('sessao');
        router.replace('/login');
        return;
      }
      if (resposta.status === 403) {
        limparRecuperacao();
        setTela('restrito');
        return;
      }
      if (resposta.status === 422) {
        // A API recusa um identificador fora do formato de e-mail ou telefone
        // com 422; o atendimento deve conferir o dado antes de buscar de novo.
        setErroDaBusca(
          'Informe um e-mail ou telefone válido para localizar a conta.',
        );
        return;
      }
      if (resposta.status === 404) {
        setErroDaBusca(
          'Nenhuma conta de atleta encontrada com esse e-mail ou telefone.',
        );
        return;
      }
      if (!resposta.ok) {
        setErroDaBusca('Não foi possível buscar a conta. Tente novamente.');
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as
        | ContaLocalizada
        | null;
      if (dados === null || typeof dados.user_id !== 'string') {
        setErroDaBusca('Não foi possível buscar a conta. Tente novamente.');
        return;
      }
      setResultadoDaBusca(dados);
    } catch {
      setErroDaBusca('Não foi possível buscar a conta. Tente novamente.');
    } finally {
      setBuscandoConta(false);
    }
  }

  async function confirmarDecisao() {
    if (
      acaoVisivel === null ||
      decidindo ||
      recarregandoDaAba ||
      desatualizadaDaAba
    ) {
      return;
    }
    if (
      (acaoVisivel.tipo === 'alterar' || acaoVisivel.tipo === 'liberar') &&
      !categoriaValida
    ) {
      return;
    }

    const {
      tipo,
      cadastro,
      categoria: categoriaDaAcao,
    } = acaoVisivel;
    const abaDaAcao: Aba = tipo === 'liberar' ? 'recusadas' : 'pendentes';
    setDecidindo(true);
    setErroDaDecisao(null);
    setConflitoDaFicha(null);

    // A recusa envia o motivo só quando há texto; a liberação confirma a
    // categoria escolhida no catálogo. As duas mantêm a revisão exibida na
    // ficha como precondição.
    const corpoDoPedido =
      tipo === 'recusar'
        ? {
            revision: cadastro.revision,
            ...(motivoDaRecusa.trim() === ''
              ? {}
              : { reason: motivoDaRecusa.trim() }),
          }
        : tipo === 'aprovar'
          ? { revision: cadastro.revision }
          : { category_id: categoriaEscolhida, revision: cadastro.revision };
    const caminho =
      tipo === 'aprovar'
        ? 'aprovar'
        : tipo === 'alterar'
          ? 'categoria'
          : tipo === 'recusar'
            ? 'recusar'
            : 'liberar';

    try {
      const resposta = await fetch(
        `/api/admin/cadastros/${cadastro.user_id}/${caminho}`,
        {
          method: tipo === 'alterar' ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(corpoDoPedido),
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );

      if (resposta.ok) {
        // A resposta da decisão já atualiza o cartão localmente; a releitura
        // da lista em seguida confirma o estado autoritativo da API.
        const resultado = (await resposta.json().catch(() => null)) as
          | {
              status?: string;
              category_id?: string;
              category_name?: string;
              revision?: number;
            }
          | null;

        if (tipo === 'aprovar' || tipo === 'recusar') {
          setRespostaDaFila((atual) =>
            atual !== null && atual.categoria === categoriaDaAcao
              ? {
                  ...atual,
                  registrations: atual.registrations.filter(
                    (item) => item.user_id !== cadastro.user_id,
                  ),
                }
              : atual,
          );
          if (tipo === 'recusar') {
            setMotivoDaRecusa('');
          }
        } else if (tipo === 'liberar') {
          setRecusados((atuais) =>
            atuais.filter((item) => item.user_id !== cadastro.user_id),
          );
        } else {
          const categoriaID = resultado?.category_id;
          const categoriaNome = resultado?.category_name;
          const revisao = resultado?.revision;
          const status = resultado?.status;
          if (
            typeof categoriaID === 'string' &&
            typeof categoriaNome === 'string' &&
            typeof revisao === 'number' &&
            typeof status === 'string'
          ) {
            setRespostaDaFila((atual) => {
              if (atual === null || atual.categoria !== categoriaDaAcao) {
                return atual;
              }
              // No recorte filtrado, a categoria nova tira a ficha desta fila
              // na hora, sem esperar a releitura: mesmo um refetch lento ou
              // com falha não pode manter o item no recorte de origem. A fila
              // sem filtro continua atualizando a mesma ficha.
              if (
                categoriaDaAcao !== null &&
                categoriaID !== categoriaDaAcao
              ) {
                return {
                  ...atual,
                  registrations: atual.registrations.filter(
                    (item) => item.user_id !== cadastro.user_id,
                  ),
                };
              }
              return {
                ...atual,
                registrations: atual.registrations.map((item) =>
                  item.user_id === cadastro.user_id
                    ? {
                        ...item,
                        category_id: categoriaID,
                        category_name: categoriaNome,
                        revision: revisao,
                        status,
                      }
                    : item,
                ),
              };
            });
          }
        }

        setConflitoDaFicha(null);
        if (abaDaAcao === 'pendentes') {
          setFichaDesatualizada(null);
        } else {
          setFichaRecusadaDesatualizada(false);
        }
        setErroDaDecisao(null);
        setAcao(null);
        if (tipo === 'liberar') {
          setRecarregandoRecusados(true);
          setTentativaDosRecusados((valor) => valor + 1);
        } else {
          setTentativa((valor) => valor + 1);
        }
        // No contexto do painel, a decisão também muda as contagens do
        // seletor; a consulta agregada é refeita sem protocolo de tempo real.
        if (emContextoDoPainel) {
          setTentativaDoPainel((valor) => valor + 1);
        }
        return;
      }

      const corpo = (await resposta.json().catch(() => null)) as
        | { error?: { code?: string } }
        | null;

      if (resposta.status === 401) {
        setAcao(null);
        limparRecuperacao();
        setTela('sessao');
        router.replace('/login');
        return;
      }
      if (resposta.status === 403) {
        setAcao(null);
        limparRecuperacao();
        setTela('restrito');
        return;
      }
      if (resposta.status === 409) {
        if (abaDaAcao === 'pendentes') {
          setFichaDesatualizada({ categoria: categoriaDaAcao });
        } else {
          setFichaRecusadaDesatualizada(true);
        }
        setErroDaDecisao(null);
        setConflitoDaFicha(
          'A ficha do cadastro mudou desde a abertura. Atualize a ficha para ver a revisão atual antes de decidir de novo.',
        );
        return;
      }
      if (corpo?.error?.code === 'invalid_category') {
        setErroDaDecisao('Escolha uma categoria válida do catálogo.');
        return;
      }
      setErroDaDecisao('Não foi possível aplicar a decisão. Tente novamente.');
    } catch {
      setErroDaDecisao('Não foi possível aplicar a decisão. Tente novamente.');
    } finally {
      setDecidindo(false);
    }
  }

  const pendentes = cadastros.length;
  // Enquanto a resposta da categoria atual não chegou, a tela mostra o
  // carregamento em vez de um vazio falso. O erro também é do recorte atual;
  // ao trocar de categoria, a consulta nova volta a carregar.
  const carregandoDaFila =
    aba === 'pendentes' &&
    tela !== 'restrito' &&
    tela !== 'sessao' &&
    tela !== 'erro' &&
    !erroDaFilaDaCategoria &&
    (tela === 'carregando' || respostaDaFilaDaCategoria === null);
  const nomeDaCategoriaDoPainel =
    linhasDoPainel.find((linha) => linha.id === categoriaDoPainel)?.nome ?? null;

  return (
    <div className="flex w-full max-w-[390px] mx-auto bg-surface flex-1 flex-col">
      <main className="w-full flex-1 px-space-5 pt-space-5 pb-space-5 flex flex-col gap-space-4">
        <header className="flex items-center justify-between gap-space-3">
          <div className="flex min-w-0 flex-col">
            <span className="font-label text-label-sm uppercase text-carmim-600">
              Gestão · Atletas
            </span>
            <h1 className="font-headline text-headline-lg text-on-surface">
              Cadastros
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-space-2">
            <div
              aria-hidden="true"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-noite text-on-secondary"
            >
              <Icone nome="admin_panel_settings" className="text-[22px]" />
            </div>
            <SinoDeNotificacoes
              href="/admin/notificacoes"
              naoLidas={naoLidas}
            />
          </div>
        </header>

      {emContextoDoPainel &&
        aba === 'pendentes' &&
        tela !== 'restrito' &&
        tela !== 'sessao' &&
        categoriasDoPainelComContagem.length > 0 &&
        categoriaDoPainel !== null && (
          <div className="flex flex-col gap-space-2">
            <SeletorDeCategoria
              categorias={categoriasDoPainelComContagem}
              selecionada={categoriaDoPainel}
              aoSelecionar={selecionarCategoriaDaFila}
            />
            <span className="font-body text-body-sm text-on-surface-variant">
              A categoria selecionada também vale para o Painel.
            </span>
          </div>
        )}

      {carregandoDaFila && (
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando os cadastros…
        </p>
      )}

      {tela === 'restrito' && (
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Acesso restrito à administração
            </h2>
          </div>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Esta área é reservada aos administradores ativos do clube. A sua
            sessão não tem permissão para revisar cadastros.
          </p>
          <Link
            href="/"
            className="siena-press min-h-[44px] inline-flex items-center font-label text-label-lg text-carmim-600"
          >
            Voltar à entrada
          </Link>
        </Card>
      )}

      {tela === 'sessao' && (
        <Card className="flex flex-col gap-space-3">
          <h2 className="font-title text-title-lg text-on-surface">
            Sua sessão expirou
          </h2>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Entre novamente para revisar os cadastros do clube.
          </p>
          <Link
            href="/login"
            className="siena-press min-h-[44px] inline-flex items-center font-label text-label-lg text-carmim-600"
          >
            Entrar
          </Link>
        </Card>
      )}

      {(tela === 'erro' || (aba === 'pendentes' && erroDaFilaDaCategoria)) && (
        <Card className="flex flex-col gap-space-3">
          <h2 className="font-title text-title-lg text-on-surface">
            Não foi possível carregar os cadastros
          </h2>
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            Tente novamente em instantes.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={tentarNovamente}
            className="rounded"
          >
            Tentar novamente
          </Botao>
        </Card>
      )}

      {tela === 'fila' && (
        <>
          <Card className="flex flex-col gap-space-3">
            <div className="flex items-center gap-space-2 text-on-surface">
              <Icone nome="person_search" className="text-[22px] text-carmim-600" />
              <h2 className="font-title text-title-lg">Buscar conta</h2>
            </div>
            <p className="font-body text-body-sm text-on-surface-variant text-pretty">
              Localize pelo e-mail ou telefone cadastrado para ajudar
              quem perdeu o acesso, mesmo com a conta ativa.
            </p>
            <form className="flex flex-col gap-space-2" onSubmit={buscarConta}>
              <label
                htmlFor="busca-conta"
                className="font-label text-label-lg text-on-surface"
              >
                E-mail ou telefone
              </label>
              <input
                id="busca-conta"
                name="identifier"
                type="text"
                autoComplete="off"
                value={identificadorDaBusca}
                onChange={(evento) =>
                  setIdentificadorDaBusca(evento.target.value)
                }
                className="w-full min-h-[44px] rounded-md bg-surface-container border border-outline px-space-3 font-body text-body-lg text-on-surface focus:outline-none focus:border-carmim-600"
              />
              <Botao
                variante="secundario"
                type="submit"
                carregando={buscandoConta}
                className="w-full"
              >
                Buscar
              </Botao>
            </form>
            {erroDaBusca !== null && (
              <p
                role="alert"
                className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
              >
                {erroDaBusca}
              </p>
            )}
            {resultadoDaBusca !== null && (
              <div className="rounded-lg border border-outline bg-surface-container-low p-space-3 flex flex-col gap-space-2">
                <span className="font-title text-[16px] text-on-surface">
                  {resultadoDaBusca.name === ''
                    ? 'Titular sem ficha'
                    : resultadoDaBusca.name}
                </span>
                <SeloDeStatus status={resultadoDaBusca.status} />
                <button
                  type="button"
                  onClick={() => abrirRecuperacao(resultadoDaBusca)}
                  className="siena-press min-h-[44px] rounded-md bg-surface-container border border-outline font-label text-label-lg text-carmim-600 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  Recuperar acesso
                </button>
              </div>
            )}
          </Card>

          <div
            role="group"
            aria-label="Filtros da fila"
            className="grid grid-cols-2 gap-space-2"
          >
            <button
              type="button"
              aria-pressed={aba === 'pendentes'}
              onClick={() => trocarAba('pendentes')}
              className={`siena-press min-h-[44px] rounded-md border px-space-3 font-label text-label-lg ${
                aba === 'pendentes'
                  ? 'border-carmim-600 bg-carmim-100 text-carmim-800'
                  : 'border-outline bg-surface-container text-on-surface'
              }`}
            >
              Pendentes
            </button>
            <button
              type="button"
              aria-pressed={aba === 'recusadas'}
              onClick={() => trocarAba('recusadas')}
              className={`siena-press min-h-[44px] rounded-md border px-space-3 font-label text-label-lg ${
                aba === 'recusadas'
                  ? 'border-carmim-600 bg-carmim-100 text-carmim-800'
                  : 'border-outline bg-surface-container text-on-surface'
              }`}
            >
              Contas recusadas
            </button>
          </div>

          {aba === 'pendentes' && (
            <>
          <h2
            id="pending-title"
            className="font-title text-title-lg text-on-surface tabular-nums"
          >
            {carregandoDaFila
              ? 'Carregando cadastros'
              : erroDaFilaDaCategoria
                ? 'Cadastros pendentes'
                : pendentes === 0
                  ? 'Nenhum cadastro aguardando aprovação'
                  : `${pendentes} aguardando aprovação`}
          </h2>

          {emContextoDoPainel && nomeDaCategoriaDoPainel !== null && (
            <p className="font-body text-body-sm text-on-surface-variant">
              Fila de {nomeDaCategoriaDoPainel}
            </p>
          )}

          {recarregando && (
            <p
              role="status"
              className="font-body text-body-lg text-on-surface-variant"
            >
              Atualizando a ficha…
            </p>
          )}

          {fichaPendenteDesatualizada &&
            acaoVisivel === null &&
            !recarregando && (
            <Card className="flex flex-col gap-space-3">
              <p
                role="alert"
                className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
              >
                A ficha do cadastro mudou desde a abertura. Atualize a ficha
                antes de decidir de novo.
              </p>
              <Botao
                variante="secundario"
                type="button"
                onClick={atualizarFicha}
                className="rounded"
              >
                Atualizar ficha
              </Botao>
            </Card>
          )}

          {pendentes === 0 &&
          !carregandoDaFila &&
          !erroDaFilaDaCategoria ? (
            <Card className="flex flex-col items-center gap-space-3 text-center">
              <div className="w-14 h-14 rounded-full bg-sucesso-suave flex items-center justify-center">
                <Icone nome="check" className="text-[26px] text-sucesso" />
              </div>
              <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                Todos os cadastros enviados já foram revisados. Quando um novo
                atleta concluir o cadastro, ele aparece nesta fila.
              </p>
            </Card>
          ) : (
            <div
              className="flex flex-col gap-space-3"
              aria-labelledby="pending-title"
            >
              {cadastros.map((cadastro) => (
                <article
                  key={cadastro.user_id}
                  className="siena-fade-slide rounded-lg bg-surface-container border border-outline p-space-4 flex flex-col gap-space-3"
                >
                  <div className="flex items-center justify-between gap-space-3">
                    <div className="flex items-center gap-space-3 min-w-0">
                      <div
                        aria-hidden="true"
                        className={`w-12 h-12 rounded-full flex items-center justify-center font-label text-label-lg shrink-0 ${corDoAvatar(cadastro.name)}`}
                      >
                        {iniciais(cadastro.name)}
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="font-title text-[16px] text-on-surface truncate">
                          {cadastro.name}
                        </span>
                        <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                          {resumoDoAtleta(cadastro)}
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-space-1">
                      <span className="font-body text-[12px] text-on-surface-variant">
                        {tempoDesdeEnvio(cadastro.submitted_at)}
                      </span>
                      <SeloDeStatus status={cadastro.status} />
                    </div>
                  </div>

                  <div className="rounded-md bg-surface-container-low px-space-3 py-space-2 flex items-center justify-between gap-space-2">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Declarou:{' '}
                      <strong className="text-on-surface">
                        {cadastro.category_name}
                      </strong>
                    </span>
                    <button
                      type="button"
                      disabled={recarregando || fichaPendenteDesatualizada}
                      onClick={() => abrirRevisao('alterar', cadastro)}
                      className="siena-press min-h-[44px] px-space-2 font-label text-label-lg text-carmim-600 disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      Alterar
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-space-3">
                    <button
                      type="button"
                      disabled={recarregando || fichaPendenteDesatualizada}
                      onClick={() => abrirRevisao('recusar', cadastro)}
                      className="siena-press min-h-[44px] rounded-md bg-surface-container border border-outline font-label text-label-lg text-on-surface disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      Recusar
                    </button>
                    <button
                      type="button"
                      disabled={recarregando || fichaPendenteDesatualizada}
                      onClick={() => abrirRevisao('aprovar', cadastro)}
                      className="siena-press min-h-[44px] rounded-md bg-sucesso text-on-sucesso flex items-center justify-center gap-1.5 font-label text-label-lg disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      <Icone nome="check" className="text-[18px]" />
                      Aprovar
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => abrirRecuperacao(cadastro)}
                    className="siena-press min-h-[44px] rounded-md bg-surface-container border border-outline font-label text-label-lg text-carmim-600"
                  >
                    Recuperar acesso
                  </button>
                </article>
              ))}
            </div>
          )}
            </>
          )}

          {aba === 'recusadas' && (
            <>
          <h2
            id="rejected-title"
            className="font-title text-title-lg text-on-surface tabular-nums"
          >
            {recusados.length === 0
              ? recusadosCarregados &&
                !recarregandoRecusados &&
                erroDosRecusados === null
                ? 'Nenhuma conta recusada'
                : 'Contas recusadas'
              : recusados.length === 1
                ? '1 conta recusada'
                : `${recusados.length} contas recusadas`}
          </h2>

          {recarregandoRecusados && (
            <p
              role="status"
              className="font-body text-body-lg text-on-surface-variant"
            >
              Carregando as contas recusadas…
            </p>
          )}

          {fichaRecusadaDesatualizada &&
            acaoVisivel === null &&
            !recarregandoRecusados && (
            <Card className="flex flex-col gap-space-3">
              <p
                role="alert"
                className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
              >
                A ficha da conta mudou desde a abertura. Atualize a ficha antes
                de decidir de novo.
              </p>
              <Botao
                variante="secundario"
                type="button"
                onClick={atualizarFicha}
                className="rounded"
              >
                Atualizar ficha
              </Botao>
            </Card>
          )}

          {erroDosRecusados !== null && (
            <Card className="flex flex-col gap-space-3">
              <p
                role="alert"
                className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
              >
                {erroDosRecusados}
              </p>
              <Botao
                variante="secundario"
                type="button"
                onClick={tentarNovamenteRecusados}
                className="rounded"
              >
                Tentar novamente
              </Botao>
            </Card>
          )}

          {recusadosCarregados &&
          !recarregandoRecusados &&
          erroDosRecusados === null &&
          recusados.length === 0 ? (
            <Card className="flex flex-col items-center gap-space-3 text-center">
              <div className="w-14 h-14 rounded-full bg-sucesso-suave flex items-center justify-center">
                <Icone nome="check" className="text-[26px] text-sucesso" />
              </div>
              <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                Nenhuma conta recusada. Contas recusadas aparecem aqui para a
                liberação do acesso.
              </p>
            </Card>
          ) : (
            <div
              className="flex flex-col gap-space-3"
              aria-labelledby="rejected-title"
            >
              {recusados.map((cadastro) => (
                <article
                  key={cadastro.user_id}
                  className="siena-fade-slide rounded-lg bg-surface-container border border-outline p-space-4 flex flex-col gap-space-3"
                >
                  <div className="flex items-center justify-between gap-space-3">
                    <div className="flex items-center gap-space-3 min-w-0">
                      <div
                        aria-hidden="true"
                        className={`w-12 h-12 rounded-full flex items-center justify-center font-label text-label-lg shrink-0 ${corDoAvatar(cadastro.name)}`}
                      >
                        {iniciais(cadastro.name)}
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="font-title text-[16px] text-on-surface truncate">
                          {cadastro.name}
                        </span>
                        <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                          {resumoDoAtleta(cadastro)}
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-space-1">
                      <span className="font-body text-[12px] text-on-surface-variant">
                        {tempoDesdeEnvio(cadastro.submitted_at)}
                      </span>
                      <SeloDeStatus status={cadastro.status} />
                    </div>
                  </div>

                  <div className="rounded-md bg-surface-container-low px-space-3 py-space-2 flex flex-col gap-space-1">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Categoria:{' '}
                      <strong className="text-on-surface">
                        {cadastro.category_name}
                      </strong>
                    </span>
                    {cadastro.rejection_reason ? (
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Motivo:{' '}
                        <strong className="text-on-surface">
                          {cadastro.rejection_reason}
                        </strong>
                      </span>
                    ) : (
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Recusada sem motivo informado.
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={
                      recarregandoRecusados || fichaRecusadaDesatualizada
                    }
                    onClick={() => abrirRevisao('liberar', cadastro)}
                    className="siena-press min-h-[44px] rounded-md bg-sucesso text-on-sucesso flex items-center justify-center gap-1.5 font-label text-label-lg disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <Icone nome="lock_open" className="text-[18px]" />
                    Liberar
                  </button>

                  <button
                    type="button"
                    onClick={() => abrirRecuperacao(cadastro)}
                    className="siena-press min-h-[44px] rounded-md bg-surface-container border border-outline font-label text-label-lg text-carmim-600"
                  >
                    Recuperar acesso
                  </button>
                </article>
              ))}
            </div>
          )}
            </>
          )}
        </>
      )}

      <BottomSheet
        aberto={acaoVisivel !== null}
        titulo={
          acaoVisivel === null
            ? 'Revisão do cadastro'
            : TITULOS_DA_ACAO[acaoVisivel.tipo]
        }
        aoFechar={fecharRevisao}
      >
        {acaoVisivel !== null && (
          <>
            <div className="flex flex-col gap-space-2 rounded bg-surface-container-low px-space-3 py-space-3">
              <span className="font-title text-[16px] text-on-surface">
                {acaoVisivel.cadastro.name}
              </span>
              <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                {resumoDoAtleta(acaoVisivel.cadastro)}
              </span>
              {acaoVisivel.cadastro.jersey_number !== null && (
                <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                  Camisa {acaoVisivel.cadastro.jersey_number}
                </span>
              )}
              <span className="font-body text-body-sm text-on-surface-variant">
                Declarou:{' '}
                <strong className="text-on-surface">
                  {acaoVisivel.cadastro.category_name}
                </strong>
              </span>
              <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                Revisão {acaoVisivel.cadastro.revision}
              </span>
            </div>

            {acaoVisivel.tipo === 'aprovar' && (
              <>
                <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                  A conta passa a ativa na categoria revisada da ficha e sai da
                  fila de pendências.
                </p>
                {conflitoDaFicha !== null ? (
                  <p
                    role="alert"
                    className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                  >
                    {conflitoDaFicha}
                  </p>
                ) : (
                  erroDaDecisao !== null && (
                    <p
                      role="alert"
                      className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                    >
                      {erroDaDecisao}
                    </p>
                  )
                )}
                <Botao
                  variante="primario"
                  type="button"
                  onClick={confirmarDecisao}
                  carregando={decidindo}
                  disabled={desatualizadaDaAba || conflitoDaFicha !== null}
                  className="w-full rounded"
                >
                  Confirmar aprovação
                </Botao>
                {(desatualizadaDaAba || conflitoDaFicha !== null) && (
                  <Botao
                    variante="secundario"
                    type="button"
                    onClick={atualizarFicha}
                    className="w-full rounded"
                  >
                    Atualizar ficha
                  </Botao>
                )}
                <Botao
                  variante="fantasma"
                  type="button"
                  onClick={fecharRevisao}
                  className="w-full rounded"
                >
                  Fechar
                </Botao>
              </>
            )}

            {(acaoVisivel.tipo === 'alterar' || acaoVisivel.tipo === 'liberar') && (
              <>
                <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                  {acaoVisivel.tipo === 'alterar'
                    ? 'A conta continua pendente e as sessões anteriores deixam de autorizar chamadas protegidas.'
                    : 'A conta passa a ativa na categoria confirmada e as sessões anteriores são revogadas. O titular entra em uma nova sessão.'}
                </p>
                {carregandoCategorias && (
                  <p
                    role="status"
                    className="font-body text-body-lg text-on-surface-variant"
                  >
                    Carregando categorias…
                  </p>
                )}
                {erroDoCatalogo !== null && (
                  <>
                    <p
                      role="alert"
                      className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                    >
                      {erroDoCatalogo}
                    </p>
                    <Botao
                      variante="secundario"
                      type="button"
                      onClick={tentarCarregarCategorias}
                      className="w-full rounded"
                    >
                      Tentar carregar de novo
                    </Botao>
                  </>
                )}
                {!carregandoCategorias && erroDoCatalogo === null && (
                  <div
                    role="group"
                    aria-label="Categorias"
                    className="flex flex-col gap-space-2"
                  >
                    {categorias.map((categoria) => (
                      <button
                        key={categoria.id}
                        type="button"
                        aria-pressed={categoriaEscolhida === categoria.id}
                        onClick={() => setCategoriaEscolhida(categoria.id)}
                        className={`siena-press min-h-[44px] rounded-md border px-space-3 text-left font-label text-label-lg ${
                          categoriaEscolhida === categoria.id
                            ? 'border-carmim-600 bg-carmim-100 text-carmim-800'
                            : 'border-outline bg-surface-container text-on-surface'
                        }`}
                      >
                        {categoria.name}
                      </button>
                    ))}
                  </div>
                )}
                {conflitoDaFicha !== null ? (
                  <p
                    role="alert"
                    className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                  >
                    {conflitoDaFicha}
                  </p>
                ) : (
                  erroDaDecisao !== null && (
                    <p
                      role="alert"
                      className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                    >
                      {erroDaDecisao}
                    </p>
                  )
                )}
                <Botao
                  variante="primario"
                  type="button"
                  onClick={confirmarDecisao}
                  carregando={decidindo}
                  disabled={
                    carregandoCategorias ||
                    erroDoCatalogo !== null ||
                    !categoriaValida ||
                    desatualizadaDaAba ||
                    conflitoDaFicha !== null
                  }
                  className="w-full rounded"
                >
                  {acaoVisivel.tipo === 'liberar'
                    ? 'Confirmar liberação'
                    : 'Confirmar alteração'}
                </Botao>
                {(desatualizadaDaAba || conflitoDaFicha !== null) && (
                  <Botao
                    variante="secundario"
                    type="button"
                    onClick={atualizarFicha}
                    className="w-full rounded"
                  >
                    Atualizar ficha
                  </Botao>
                )}
                <Botao
                  variante="fantasma"
                  type="button"
                  onClick={fecharRevisao}
                  className="w-full rounded"
                >
                  Fechar
                </Botao>
              </>
            )}

            {acaoVisivel.tipo === 'recusar' && (
              <>
                <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                  A conta fica bloqueada e sai da fila de pendências. O titular
                  só volta a entrar depois de uma liberação explícita da
                  administração.
                </p>
                <div className="flex flex-col gap-space-2">
                  <label
                    htmlFor="motivo-da-recusa"
                    className="font-label text-label-lg text-on-surface"
                  >
                    Motivo (opcional)
                  </label>
                  <textarea
                    id="motivo-da-recusa"
                    value={motivoDaRecusa}
                    onChange={(evento) =>
                      setMotivoDaRecusa(evento.target.value)
                    }
                    rows={3}
                    className="w-full rounded-md bg-surface-container border border-outline px-space-3 py-space-2 font-body text-body-lg text-on-surface focus:outline-none focus:border-carmim-600"
                  />
                  <span className="font-body text-body-sm text-on-surface-variant">
                    O motivo aparece na área de contas recusadas; deixe em
                    branco quando não houver justificativa.
                  </span>
                </div>
                {conflitoDaFicha !== null ? (
                  <p
                    role="alert"
                    className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                  >
                    {conflitoDaFicha}
                  </p>
                ) : (
                  erroDaDecisao !== null && (
                    <p
                      role="alert"
                      className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                    >
                      {erroDaDecisao}
                    </p>
                  )
                )}
                <Botao
                  variante="primario"
                  type="button"
                  onClick={confirmarDecisao}
                  carregando={decidindo}
                  disabled={desatualizadaDaAba || conflitoDaFicha !== null}
                  className="w-full rounded"
                >
                  Confirmar recusa
                </Botao>
                {(desatualizadaDaAba || conflitoDaFicha !== null) && (
                  <Botao
                    variante="secundario"
                    type="button"
                    onClick={atualizarFicha}
                    className="w-full rounded"
                  >
                    Atualizar ficha
                  </Botao>
                )}
                <Botao
                  variante="fantasma"
                  type="button"
                  onClick={fecharRevisao}
                  className="w-full rounded"
                >
                  Fechar
                </Botao>
              </>
            )}
          </>
        )}
      </BottomSheet>

      <BottomSheet
        aberto={recuperacao !== null}
        titulo="Recuperar acesso"
        aoFechar={fecharRecuperacao}
      >
        {recuperacao !== null && (
          <>
            <div className="flex flex-col gap-space-2 rounded bg-surface-container-low px-space-3 py-space-3">
              <span className="font-title text-[16px] text-on-surface">
                {recuperacao.name === ''
                  ? 'Titular sem ficha'
                  : recuperacao.name}
              </span>
              <SeloDeStatus status={recuperacao.status} />
            </div>

            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Antes de gerar, confirme a identidade do titular pelos meios que o
              clube já usa. O link vale por <strong>30 minutos</strong>, é de
              uso único e deve ser entregue <strong>manualmente</strong> ao
              titular. O app não envia e-mail nem WhatsApp.
            </p>

            {erroDaRecuperacao !== null && (
              <p
                role="alert"
                className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
              >
                {erroDaRecuperacao}
              </p>
            )}

            <Botao
              variante="primario"
              type="button"
              onClick={gerarLinkDeRecuperacao}
              carregando={gerandoLink}
              className="w-full rounded"
            >
              Gerar link de recuperação
            </Botao>

            {linkDeRecuperacao !== '' && (
              <div className="flex flex-col gap-space-2">
                <label
                  htmlFor="link-de-recuperacao"
                  className="font-label text-label-lg text-on-surface"
                >
                  Link de recuperação
                </label>
                <input
                  id="link-de-recuperacao"
                  ref={linkDeRecuperacaoRef}
                  type="text"
                  readOnly
                  value={linkDeRecuperacao}
                  onFocus={(evento) => evento.currentTarget.select()}
                  className="w-full min-h-[44px] rounded-md bg-surface-container border border-outline px-space-3 font-body text-body-sm text-on-surface"
                />
                <Botao
                  variante="secundario"
                  type="button"
                  onClick={copiarLinkDeRecuperacao}
                  icone="content_copy"
                  className="w-full rounded"
                >
                  Copiar link
                </Botao>
                {linkCopiado !== null && (
                  <p
                    role="status"
                    className="rounded-sm bg-sucesso-suave px-space-3 py-space-2 font-body text-body-sm text-sucesso"
                  >
                    {linkCopiado === 'copiado'
                      ? 'Link copiado.'
                      : 'Não foi possível copiar automaticamente. O campo está selecionado; copie manualmente.'}
                  </p>
                )}
                <span className="font-body text-body-sm text-on-surface-variant">
                  Entregue o link manualmente ao titular depois de conferir a
                  identidade. Ele expira em 30 minutos, serve uma única vez e
                  revoga qualquer link anterior da mesma conta.
                </span>
              </div>
            )}

            <Botao
              variante="fantasma"
              type="button"
              onClick={fecharRecuperacao}
              className="w-full rounded"
            >
              Fechar
            </Botao>
          </>
        )}
      </BottomSheet>

        <BotaoSair className="w-full" />
      </main>
    </div>
  );
}

// useSearchParams exige um limite de Suspense para a rota poder ser
// pré-renderizada; a fila em si continua toda no componente cliente acima.
export default function PaginaAdminCadastros() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
          <main className="w-full flex-1 px-space-5 pt-space-5 pb-space-5">
            <p
              role="status"
              className="font-body text-body-lg text-on-surface-variant"
            >
              Carregando os cadastros…
            </p>
          </main>
        </div>
      }
    >
      <ConteudoDaFila />
    </Suspense>
  );
}
