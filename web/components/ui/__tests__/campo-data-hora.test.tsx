import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  aplicarMascaraDataBR,
  aplicarMascaraHoraBR,
  dataBRParaIso,
  ehDataBRValida,
  ehHoraBRValida,
  horaBRParaIso,
  horaIsoParaHoraBR,
  isoParaDataBR,
} from '../../../lib/formato-data-hora';
import { CampoDataBR, CampoHoraBR } from '../campo-data-hora';

function CampoDataControlado({
  inicial = '',
  erro,
  ariaDescribedBy,
}: {
  inicial?: string;
  erro?: string;
  ariaDescribedBy?: string;
}) {
  const [valor, setValor] = useState(inicial);
  return (
    <div>
      <CampoDataBR
        id="campo-data"
        label="Data"
        valor={valor}
        aoMudar={setValor}
        erro={erro}
        aria-describedby={ariaDescribedBy}
        required
      />
      <output data-testid="valor-data">{valor}</output>
    </div>
  );
}

function CampoHoraControlado({ inicial = '' }: { inicial?: string }) {
  const [valor, setValor] = useState(inicial);
  return (
    <div>
      <CampoHoraBR id="campo-hora" label="Hora" valor={valor} aoMudar={setValor} />
      <output data-testid="valor-hora">{valor}</output>
    </div>
  );
}

describe('Formatação pt-BR de data e hora', () => {
  it('converte data ISO e dd/mm/aaaa nos dois sentidos', () => {
    expect(isoParaDataBR('2026-03-05')).toBe('05/03/2026');
    expect(dataBRParaIso('05/03/2026')).toBe('2026-03-05');
    expect(isoParaDataBR('data-invalida')).toBe('');
    expect(dataBRParaIso('2026-03-05')).toBe('');
  });

  it('valida calendário real, incluindo anos bissextos', () => {
    expect(ehDataBRValida('29/02/2024')).toBe(true);
    expect(ehDataBRValida('29/02/2025')).toBe(false);
    expect(ehDataBRValida('31/02/2026')).toBe(false);
    expect(ehDataBRValida('31/04/2026')).toBe(false);
    expect(ehDataBRValida('00/01/2026')).toBe(false);
    expect(ehDataBRValida('01/13/2026')).toBe(false);
    expect(dataBRParaIso('29/02/2024')).toBe('2024-02-29');
    expect(dataBRParaIso('31/02/2026')).toBe('');
    expect(isoParaDataBR('2025-02-29')).toBe('');
  });

  it('aplica máscara progressiva de data', () => {
    expect(aplicarMascaraDataBR('05032026')).toBe('05/03/2026');
    expect(aplicarMascaraDataBR('0503')).toBe('05/03');
    expect(aplicarMascaraDataBR('05/03/2026')).toBe('05/03/2026');
    expect(aplicarMascaraDataBR('123456789')).toBe('12/34/5678');
  });

  it('converte hora HH:MM e HHhMM e rejeita valores fora da faixa', () => {
    expect(horaIsoParaHoraBR('08:00')).toBe('08h00');
    expect(horaBRParaIso('19h30')).toBe('19:30');
    expect(horaIsoParaHoraBR('24:00')).toBe('');
    expect(horaIsoParaHoraBR('19:60')).toBe('');
    expect(horaBRParaIso('24h00')).toBe('');
    expect(horaBRParaIso('19h60')).toBe('');
    expect(ehHoraBRValida('19h30')).toBe(true);
    expect(ehHoraBRValida('9h30')).toBe(false);
    expect(aplicarMascaraHoraBR('1930')).toBe('19h30');
    expect(aplicarMascaraHoraBR('19:30')).toBe('19h30');
  });
});

describe('Campos de data e hora', () => {
  it('CampoDataBR usa input de texto mascarado e emite ISO só quando completo e válido', async () => {
    const usuario = userEvent.setup();
    render(<CampoDataControlado inicial="2026-03-05" />);

    const input = screen.getByLabelText('Data');
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('placeholder', 'dd/mm/aaaa');
    expect(input).toHaveValue('05/03/2026');

    await usuario.clear(input);
    expect(screen.getByTestId('valor-data')).toHaveTextContent('');

    await usuario.type(input, '31022026');
    expect(input).toHaveValue('31/02/2026');
    expect(screen.getByTestId('valor-data')).toHaveTextContent('');

    await usuario.clear(input);
    await usuario.type(input, '29022024');
    expect(input).toHaveValue('29/02/2024');
    expect(screen.getByTestId('valor-data')).toHaveTextContent('2024-02-29');

    await usuario.clear(input);
    expect(screen.getByTestId('valor-data')).toHaveTextContent('');
  });

  it('CampoHoraBR exibe HHhMM e emite HH:MM quando válido', async () => {
    const usuario = userEvent.setup();
    render(<CampoHoraControlado />);

    const input = screen.getByLabelText('Hora');
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('placeholder', 'HHhMM');

    await usuario.type(input, '1930');
    expect(input).toHaveValue('19h30');
    expect(screen.getByTestId('valor-hora')).toHaveTextContent('19:30');

    await usuario.clear(input);
    expect(screen.getByTestId('valor-hora')).toHaveTextContent('');

    await usuario.type(input, '2460');
    expect(input).toHaveValue('24h60');
    expect(screen.getByTestId('valor-hora')).toHaveTextContent('');
  });

  it('expõe label, erro e aria-describedby acessíveis', () => {
    render(
      <div>
        <span id="ajuda-data">Informe a data no formato dia/mês/ano.</span>
        <CampoDataControlado erro="Data inválida" ariaDescribedBy="ajuda-data" />
      </div>,
    );

    const input = screen.getByLabelText('Data');
    expect(input).toBeRequired();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'ajuda-data campo-data-erro');
    expect(screen.getByRole('alert')).toHaveTextContent('Data inválida');
  });

  it('sincroniza o texto exibido quando o valor ISO muda externamente', () => {
    const { rerender } = render(<CampoDataBR label="Data" valor="2026-03-05" aoMudar={() => {}} />);
    expect(screen.getByLabelText('Data')).toHaveValue('05/03/2026');

    rerender(<CampoHoraBR label="Hora" valor="08:00" aoMudar={() => {}} />);
    expect(screen.getByLabelText('Hora')).toHaveValue('08h00');
  });
});
