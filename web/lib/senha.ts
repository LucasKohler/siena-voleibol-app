// Política de senha compartilhada por A03 e A20. A contagem é por pontos de
// código e as categorias Unicode são as mesmas da API em Go: Lu (letra
// maiúscula), Nd (número decimal) e P/S (pontuação ou símbolo). O servidor é a
// autoridade final; a tela antecipa os mesmos critérios.

export type CriterioDeSenha = {
  rotulo: string;
  falta: string;
  atendido: boolean;
};

export function avaliarSenha(senha: string): CriterioDeSenha[] {
  return [
    {
      rotulo: 'Pelo menos 9 caracteres',
      falta: 'pelo menos 9 caracteres',
      atendido: [...senha].length >= 9,
    },
    {
      rotulo: 'Letra maiúscula',
      falta: 'uma letra maiúscula',
      atendido: /\p{Lu}/u.test(senha),
    },
    {
      rotulo: 'Um número',
      falta: 'um número',
      atendido: /\p{Nd}/u.test(senha),
    },
    {
      rotulo: 'Um símbolo',
      falta: 'um símbolo',
      atendido: /[\p{P}\p{S}]/u.test(senha),
    },
  ];
}

export function criteriosFaltando(criterios: CriterioDeSenha[]): string[] {
  return criterios
    .filter((criterio) => !criterio.atendido)
    .map((criterio) => criterio.falta);
}

export function senhaAtendeAPolitica(senha: string): boolean {
  return avaliarSenha(senha).every((criterio) => criterio.atendido);
}
