import { FichaDoMembro } from '@/components/clube/ficha-do-membro';

// Rota de A19. O tipo e o identificador chegam pela URL; a API reaplica o
// recorte da categoria da sessão e a interface só apresenta a projeção
// permitida para o tipo do membro.
export default async function PerfilDoMembroDoClube({
  params,
}: {
  params: Promise<{ tipo: string; id: string }>;
}) {
  const { tipo, id } = await params;

  // A chave reinicia o estado da ficha ao trocar de membro, para uma resposta
  // atrasada do membro anterior não aparecer na rota nova.
  return <FichaDoMembro key={`${tipo}/${id}`} tipo={tipo} id={id} />;
}
