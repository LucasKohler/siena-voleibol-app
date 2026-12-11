import { cx } from '@/lib/cx';

// Avatar de A22 derivado do nome do próprio atleta. O carmim fixo é o do
// resumo pessoal da referência screens/a22-meu-perfil/MeuPerfil.html; as
// iniciais são decorativas e o nome sempre aparece ao lado como texto.

export function iniciaisDoNome(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) {
    return '?';
  }
  const primeira = partes[0][0] ?? '';
  const ultima = partes.length > 1 ? (partes[partes.length - 1][0] ?? '') : '';
  return `${primeira}${ultima}`.toUpperCase();
}

export function AvatarDoPerfil({
  nome,
  className,
}: {
  nome: string;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cx(
        'flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-carmim-600 font-headline text-headline-md text-on-primary ring-2 ring-on-primary/20',
        className,
      )}
    >
      {iniciaisDoNome(nome)}
    </div>
  );
}
