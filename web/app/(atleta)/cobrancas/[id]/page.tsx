import { DetalheDaCobranca } from '@/components/financeiro/detalhe-da-cobranca';

// Rota de A12 · Pagar com PIX / detalhe da cobrança. O grupo (atleta)
// já aplica a casca e a barra inferior; o proxy garante a sessão de
// atleta ativo antes desta página. O id da URL só escolhe a cobrança:
// a API devolve o mesmo 404 para inexistente e para cobrança de outro
// titular, e revalida posse, PIX, envio e acesso a cada pedido.
export default async function DetalheDaCobrancaDoAtleta({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <DetalheDaCobranca key={id} cobrancaId={id} />;
}
