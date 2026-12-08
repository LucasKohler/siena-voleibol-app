'use client';

// O sino da Home e o de B01 compartilham a mesma consulta de contagem e a
// mesma sincronização de leitura de A21. O caminho antigo permanece como
// reexportação para não duplicar o hook nas telas da área do atleta.
export { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
