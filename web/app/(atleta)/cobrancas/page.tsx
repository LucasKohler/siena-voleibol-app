import { TelaDeCobrancasDoAtleta } from '@/components/financeiro/lista-de-cobrancas';

// Rota de A11 · Cobranças. O grupo (atleta) já aplica a casca e a barra
// inferior; o proxy garante a sessão de atleta ativo antes desta página.
// A lista é só das cobranças do titular da sessão, lida da API a cada
// abertura — inclusive depois do retorno de um envio em A12.
export default function CobrancasDoAtleta() {
  return <TelaDeCobrancasDoAtleta />;
}
