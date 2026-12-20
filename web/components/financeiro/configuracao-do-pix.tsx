'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Botao } from '../ui/botao';
import { Card } from '../ui/card';
import { Icone } from '../ui/icone';
import { useToast } from '../ui/toast';
import {
  lerConfiguracaoDoPix,
  type ConfiguracaoDoPix as ConfiguracaoDoPixTipo,
} from './pix-api';

// B06 · Configurações do financeiro (change financeiro-pix, D2): a edição do
// código PIX global do clube. Um código só vale para todas as cobranças aptas
// — nunca um código por cobrança —, então só o admin global ativo salva: a
// API revalida papel, versão de sessão e escopo global na transação e responde
// 403 ao admin restrito a categorias. A leitura pré-preenche o campo e traz a
// autoria da última edição; salvar grava código, autor e horário de uma vez e
// as próximas consultas de A12 recebem o mesmo código atualizado. Os demais
// controles de B06 (fila e revisão de comprovantes) pertencem às suas tarefas.

type Tela = 'carregando' | 'pronto' | 'restrito' | 'sessao' | 'erro';

const FORMATO_DA_ATUALIZACAO = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'America/Sao_Paulo',
});

function formatarAtualizacao(instante: string): string {
  const data = new Date(instante);
  return Number.isNaN(data.getTime())
    ? instante
    : FORMATO_DA_ATUALIZACAO.format(data);
}

export function ConfiguracaoDoPix() {
  const router = useRouter();
  const { mostrar } = useToast();
  const [tela, setTela] = useState<Tela>('carregando');
  const [configuracao, setConfiguracao] =
    useState<ConfiguracaoDoPixTipo | null>(null);
  const [codigo, setCodigo] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erroAoSalvar, setErroAoSalvar] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let ativo = true;

    async function carregarPix() {
      try {
        const resposta = await fetch('/api/admin/financeiro/pix', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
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
          setTela('erro');
          return;
        }
        const dados = (await resposta.json().catch(() => null)) as unknown;
        if (!ativo) {
          return;
        }
        const lida = lerConfiguracaoDoPix(dados);
        if (lida === null) {
          setTela('erro');
          return;
        }
        setConfiguracao(lida);
        setCodigo(lida.codigoPix ?? '');
        setTela('pronto');
      } catch {
        if (ativo) {
          setTela('erro');
        }
      }
    }

    void carregarPix();
    return () => {
      ativo = false;
    };
  }, [router, tentativa]);

  async function salvarPix(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (salvando || tela !== 'pronto') {
      return;
    }
    const codigoAparado = codigo.trim();
    // Só as pontas são aparadas: o espaço simples interno (campos 59/60 do
    // BR Code) é preservado byte a byte; qualquer outro espaço ou controle
    // interno (newline, tabulação) é rejeitado aqui e de novo na API.
    if (
      codigoAparado === '' ||
      /[^\S ]|[\u0000-\u001F\u007F]/.test(codigoAparado)
    ) {
      setErroAoSalvar(
        'Cole o código PIX completo, sem quebras de linha entre os trechos.',
      );
      return;
    }

    setSalvando(true);
    setErroAoSalvar(null);
    try {
      const resposta = await fetch('/api/admin/financeiro/pix', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codigo_pix: codigoAparado }),
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (resposta.status === 401) {
        setTela('sessao');
        router.replace('/login');
        return;
      }
      if (resposta.status === 403) {
        setErroAoSalvar(
          'Só um admin global ativo pode editar o PIX do clube.',
        );
        return;
      }
      if (resposta.status === 400) {
        setErroAoSalvar(
          'Código PIX inválido: cole a sequência completa, sem quebras de linha internas.',
        );
        return;
      }
      if (!resposta.ok) {
        setErroAoSalvar('Não foi possível salvar o código PIX. Tente novamente.');
        return;
      }
      const dados = (await resposta.json().catch(() => null)) as unknown;
      const salva = lerConfiguracaoDoPix(dados);
      if (salva === null) {
        setErroAoSalvar('Não foi possível salvar o código PIX. Tente novamente.');
        return;
      }
      setConfiguracao(salva);
      setCodigo(salva.codigoPix ?? '');
      mostrar({ mensagem: 'Código PIX atualizado' });
    } catch {
      setErroAoSalvar('Não foi possível salvar o código PIX. Tente novamente.');
    } finally {
      setSalvando(false);
    }
  }

  if (tela === 'carregando') {
    return (
      <p role="status" className="font-body text-body-lg text-on-surface-variant">
        Carregando o código PIX…
      </p>
    );
  }

  if (tela === 'restrito') {
    return (
      <Card className="flex flex-col gap-space-3">
        <div className="flex items-center gap-space-2 text-on-surface">
          <Icone nome="lock" className="text-[22px] text-carmim-600" />
          <h2 className="font-title text-title-lg">
            Acesso restrito à administração
          </h2>
        </div>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Esta área é reservada aos administradores ativos do clube. A sua
          sessão não tem permissão para editar o PIX do clube.
        </p>
      </Card>
    );
  }

  if (tela === 'sessao') {
    return (
      <Card className="flex flex-col gap-space-3">
        <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Entre novamente para administrar o financeiro do clube.
        </p>
      </Card>
    );
  }

  if (tela === 'erro') {
    return (
      <Card className="flex flex-col gap-space-3">
        <h2 className="font-title text-title-lg">
          Não foi possível carregar o código PIX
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
          onClick={() => {
            setTela('carregando');
            setTentativa((valor) => valor + 1);
          }}
          className="rounded-md"
        >
          Tentar novamente
        </Botao>
      </Card>
    );
  }

  return (
    <Card className="flex flex-col gap-space-3 rounded-xl p-space-5">
      <div className="flex items-center gap-space-2 text-on-surface">
        <Icone nome="qr_code_2" className="text-[22px] text-carmim-600" />
        <h2 className="font-title text-title-lg">Código PIX do clube</h2>
      </div>
      <p className="font-body text-body-sm text-on-surface-variant text-pretty">
        Este é o código único usado em todas as cobranças aptas a pagamento.
        Ao salvar, os atletas passam a copiar e a ler no QR Code exatamente
        esta sequência.
      </p>

      <form className="flex flex-col gap-space-3" onSubmit={salvarPix}>
        <div className="flex flex-col gap-space-2">
          <label
            htmlFor="codigo-pix-do-clube"
            className="font-label text-label-lg text-on-surface"
          >
            PIX copia e cola
          </label>
          <textarea
            id="codigo-pix-do-clube"
            name="codigo_pix"
            rows={4}
            autoComplete="off"
            spellCheck={false}
            value={codigo}
            onChange={(evento) => setCodigo(evento.target.value)}
            className="w-full rounded-md border border-outline bg-surface-container px-space-3 py-space-2 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none"
          />
          <span className="font-body text-body-sm text-on-surface-variant">
            Espaços nas pontas são removidos ao salvar; os espaços simples
            internos são mantidos.
          </span>
        </div>

        {configuracao?.atualizadoEm != null && (
          <p className="font-body text-body-sm text-on-surface-variant tabular-nums">
            Atualizado em {formatarAtualizacao(configuracao.atualizadoEm)}
          </p>
        )}

        {erroAoSalvar !== null && (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erroAoSalvar}
          </p>
        )}

        <Botao
          variante="primario"
          type="submit"
          icone="check"
          carregando={salvando}
          className="w-full rounded-md"
        >
          Salvar código PIX
        </Botao>
      </form>
    </Card>
  );
}
