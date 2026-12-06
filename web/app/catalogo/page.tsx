import { notFound } from 'next/navigation';
import { CatalogoCliente } from './catalogo-cliente';

export default function PaginaCatalogo() {
  if (process.env.NODE_ENV === 'production') {
    notFound();
  }

  return <CatalogoCliente />;
}
