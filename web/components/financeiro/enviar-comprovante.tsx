'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Botao } from '../ui/botao';
import { Card } from '../ui/card';
import {
  enviarComprovanteDoAtleta,
  ErroDaConsultaDoAtleta,
  LIMITE_DO_ARQUIVO_BYTES,
  type EnvioAceito,
} from './cobrancas-do-atleta-api';

// Envio do comprovante de A12 (change financeiro-pix, D3/D4; tarefa
// 3.2): um único arquivo PDF, JPEG ou PNG de até 10 MB para a cobrança
// em aberto ou atrasada da própria atleta. A validação local corta
// tipo e tamanho antes da rede — o servidor continua sendo a
// autoridade: ele decide o tipo real pela assinatura do conteúdo,
// grava sob chave própria no bucket privado e só então vincula o
// envio e move a cobrança para receipt_under_review. Um 409 (outro
// envio venceu a corrida, ou a cobrança mudou de estado) não inventa
// sucesso: avisa e pede ao detalhe a releitura do estado canônico.

export type PropriedadesDoEnviarComprovante = {
  cobrancaId: string;
  aoSucesso: (envio: EnvioAceito) => void;
  aoConflito: () => void;
};

const TIPOS_ACEITOS = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const EXTENSOES_ACEITAS = new Set(['.pdf', '.jpg', '.jpeg', '.png']);

function tipoAceito(arquivo: File): boolean {
  const tipo = arquivo.type.toLowerCase();
  if (TIPOS_ACEITOS.has(tipo)) {
    return true;
  }
  // Sem Content-Type útil (alguns seletores de arquivo mobile não o
  // informam), a extensão é o corte preliminar; a assinatura real do
  // conteúdo continua decidida no servidor, nunca aqui.
  const ponto = arquivo.name.lastIndexOf('.');
  const extensao = ponto >= 0 ? arquivo.name.slice(ponto).toLowerCase() : '';
  return EXTENSOES_ACEITAS.has(extensao);
}

export function EnviarComprovante({
  cobrancaId,
  aoSucesso,
  aoConflito,
}: PropriedadesDoEnviarComprovante) {
  const router = useRouter();
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  // Guarda síncrona do envio em curso: registrada antes de qualquer
  // await, ela barra um segundo submit no mesmo tick, quando o estado
  // React do primeiro ainda não foi aplicado.
  const enviandoRef = useRef(false);

  function aoTrocarArquivo(evento: ChangeEvent<HTMLInputElement>) {
    const escolhido = evento.target.files?.[0] ?? null;
    setArquivo(escolhido);
    setErro(null);
  }

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviandoRef.current || arquivo === null) {
      return;
    }
    if (arquivo.size === 0) {
      setErro('O arquivo está vazio. Selecione um comprovante válido.');
      return;
    }
    if (arquivo.size > LIMITE_DO_ARQUIVO_BYTES) {
      setErro(
        'O arquivo está acima do limite de 10 MB. Envie um PDF, JPEG ou PNG menor.',
      );
      return;
    }
    if (!tipoAceito(arquivo)) {
      setErro('Envie um arquivo PDF, JPEG ou PNG.');
      return;
    }

    enviandoRef.current = true;
    setEnviando(true);
    setErro(null);
    try {
      const envio = await enviarComprovanteDoAtleta(cobrancaId, arquivo);
      setArquivo(null);
      aoSucesso(envio);
    } catch (erroDoEnvio) {
      if (erroDoEnvio instanceof ErroDaConsultaDoAtleta) {
        if (erroDoEnvio.status === 401) {
          router.replace('/login');
          return;
        }
        if (erroDoEnvio.status === 409) {
          setErro(
            'Esta cobrança já não aceita um novo envio. Estamos verificando o estado atual dela.',
          );
          aoConflito();
          return;
        }
        if (erroDoEnvio.status === 413) {
          setErro(
            'O arquivo está acima do limite de 10 MB. Envie um PDF, JPEG ou PNG menor.',
          );
          return;
        }
        if (erroDoEnvio.status === 400) {
          setErro('Arquivo inválido. Envie um PDF, JPEG ou PNG de até 10 MB.');
          return;
        }
        if (erroDoEnvio.status === 404) {
          setErro('Não encontramos esta cobrança para o envio do comprovante.');
          return;
        }
        if (erroDoEnvio.status === 403) {
          setErro('Você não tem permissão para enviar comprovante nesta cobrança.');
          return;
        }
      }
      setErro('Não foi possível enviar o comprovante. Tente novamente em instantes.');
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
    }
  }

  return (
    <Card className="flex flex-col gap-space-3">
      <h2 className="font-title text-title-lg text-on-surface">
        Já paguei · enviar comprovante
      </h2>
      <p className="font-body text-body-sm text-on-surface-variant text-pretty">
        Envie o comprovante do PIX em PDF, JPEG ou PNG de até 10 MB. O
        clube confere o extrato e confirma o pagamento.
      </p>

      <form className="flex flex-col gap-space-3" onSubmit={(evento) => void aoEnviar(evento)}>
        <div className="flex flex-col gap-space-2">
          <label
            htmlFor="arquivo-do-comprovante"
            className="font-label text-label-lg text-on-surface"
          >
            Arquivo do comprovante
          </label>
          <input
            id="arquivo-do-comprovante"
            name="arquivo"
            type="file"
            accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
            disabled={enviando}
            onChange={aoTrocarArquivo}
            className="w-full rounded bg-surface-container border border-outline px-space-3 py-space-2 font-body text-body-lg text-on-surface focus:outline-none focus:border-carmim-600"
          />
          {arquivo !== null && (
            <span className="font-body text-body-sm text-on-surface-variant">
              Selecionado: {arquivo.name}
            </span>
          )}
        </div>

        {erro !== null && (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erro}
          </p>
        )}

        <Botao
          variante="secundario"
          type="submit"
          icone="upload"
          carregando={enviando}
          disabled={arquivo === null}
          className="w-full rounded"
        >
          Enviar comprovante
        </Botao>
      </form>
    </Card>
  );
}
