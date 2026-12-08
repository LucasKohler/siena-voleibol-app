import { cx } from '@/lib/cx';

// Avatar de A18/A19 derivado do nome real do membro. A cor não carrega
// significado de papel ou categoria; é só uma variação estável da paleta para
// distinguir as fichas. O componente é decorativo: o nome sempre aparece ao
// lado como texto.

const CORES = [
  'bg-carmim-600 text-on-primary',
  'bg-info text-on-info',
  'bg-sucesso text-on-sucesso',
  'bg-avatar-laranja text-on-primary',
  'bg-tinta-700 text-on-primary',
  'bg-avatar-roxo text-on-primary',
];

export function iniciaisDoNome(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) {
    return '?';
  }
  const primeira = partes[0][0] ?? '';
  const ultima = partes.length > 1 ? (partes[partes.length - 1][0] ?? '') : '';
  return `${primeira}${ultima}`.toUpperCase();
}

function corDoNome(nome: string): string {
  let soma = 0;
  for (const letra of nome) {
    soma += letra.codePointAt(0) ?? 0;
  }
  return CORES[soma % CORES.length];
}

export function AvatarDoMembro({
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
        'flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-label text-label-lg',
        corDoNome(nome),
        className,
      )}
    >
      {iniciaisDoNome(nome)}
    </div>
  );
}
