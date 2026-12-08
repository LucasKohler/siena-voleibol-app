'use client';

import { createContext, useContext, type ReactNode } from 'react';

// Identidade administrativa resolvida no servidor pelo layout de /admin. A
// chave da categoria compartilhada em B01 e B02 depende da conta, então as
// duas telas leem o mesmo identificador confirmado pela API em vez de repetir
// a consulta de sessão no cliente. Nenhum valor daqui concede acesso: a API
// continua revalidando papel, status e versão da sessão em cada leitura.

type ContextoDoAdmin = {
  adminId: string | null;
};

const ContextoDaContaAdministrativa = createContext<ContextoDoAdmin>({
  adminId: null,
});

export function ProvedorDoAdmin({
  adminId,
  children,
}: {
  adminId: string;
  children: ReactNode;
}) {
  return (
    <ContextoDaContaAdministrativa.Provider value={{ adminId }}>
      {children}
    </ContextoDaContaAdministrativa.Provider>
  );
}

export function useAdminId(): string | null {
  return useContext(ContextoDaContaAdministrativa).adminId;
}
