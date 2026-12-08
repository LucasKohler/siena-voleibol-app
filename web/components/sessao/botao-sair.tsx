'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Botao } from '@/components/ui/botao';

// Encerra a sessão pela rota de mesma origem e volta à entrada do clube. O
// cookie siena_sessao é removido pela API; a navegação recarrega A01 já como
// visitante. A ação é usada por quem autentica sem destino funcional (coach)
// e por A06 na saída da análise. Só há navegação quando a API confirma o
// encerramento (204) ou quando a sessão já não existe (401); qualquer outra
// resposta ou falha de rede mantém a página e informa o ocorrido.

const mensagemDeFalha = 'Não foi possível sair agora. Tente novamente.';

export function BotaoSair({ className }: { className?: string }) {
  const router = useRouter();
  const [saindo, setSaindo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function sair() {
    if (saindo) {
      return;
    }
    setErro(null);
    setSaindo(true);
    try {
      const resposta = await fetch('/api/auth/logout', { method: 'POST' });
      if (resposta.ok || resposta.status === 401) {
        router.replace('/');
        router.refresh();
        return;
      }
      setErro(mensagemDeFalha);
    } catch {
      setErro(mensagemDeFalha);
    } finally {
      setSaindo(false);
    }
  }

  return (
    <div className="flex w-full flex-col gap-space-2">
      <Botao
        variante="secundario"
        icone="logout"
        carregando={saindo}
        onClick={sair}
        className={className}
      >
        Sair da conta
      </Botao>
      {erro ? (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          {erro}
        </p>
      ) : null}
    </div>
  );
}
