import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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
  required = true,
}: {
  inicial?: string;
  erro?: string;
  ariaDescribedBy?: string;
  required?: boolean;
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
        required={required}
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
    expect(aplicarMascaraHoraBR('08:30 PM')).toBe('20h30');
    expect(aplicarMascaraHoraBR('8:30 pm')).toBe('20h30');
    expect(aplicarMascaraHoraBR('12:15 AM')).toBe('00h15');
    expect(aplicarMascaraHoraBR('12:15 PM')).toBe('12h15');
    expect(aplicarMascaraHoraBR('1:05 AM')).toBe('01h05');
    expect(aplicarMascaraHoraBR('1:05 PM')).toBe('13h05');
    expect(aplicarMascaraHoraBR('08: PM')).not.toBe('20h00');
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

  it('limpa o ISO mantendo o rascunho parcial e marca invalidade nativa da data', () => {
    render(<CampoDataControlado inicial="2026-03-05" />);

    const input = screen.getByLabelText('Data') as HTMLInputElement;
    expect(screen.getByTestId('valor-data')).toHaveTextContent('2026-03-05');

    fireEvent.change(input, { target: { value: '05/03/202' } });

    expect(input).toHaveValue('05/03/202');
    expect(screen.getByTestId('valor-data')).toHaveTextContent('');
    expect(input.validity.customError).toBe(true);
    expect(input.validationMessage).toBe('Informe uma data válida no formato dd/mm/aaaa');
    expect(input).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(input, { target: { value: '05/03/2027' } });

    expect(input).toHaveValue('05/03/2027');
    expect(screen.getByTestId('valor-data')).toHaveTextContent('2027-03-05');
    expect(input.validity.customError).toBe(false);
    expect(input.validationMessage).toBe('');
  });

  it('limpa o ISO e marca invalidade nativa em rascunho parcial de hora', () => {
    render(<CampoHoraControlado inicial="08:00" />);

    const input = screen.getByLabelText('Hora') as HTMLInputElement;
    expect(screen.getByTestId('valor-hora')).toHaveTextContent('08:00');

    fireEvent.change(input, { target: { value: '08h3' } });

    expect(input).toHaveValue('08h3');
    expect(screen.getByTestId('valor-hora')).toHaveTextContent('');
    expect(input.validity.customError).toBe(true);
    expect(input.validationMessage).toBe('Informe um horário válido no formato HHhMM');
  });

  it('interpreta AM/PM colado no campo de hora e converte para 24h', () => {
    render(<CampoHoraControlado />);

    const input = screen.getByLabelText('Hora');

    fireEvent.change(input, { target: { value: '08:30 PM' } });
    expect(input).toHaveValue('20h30');
    expect(screen.getByTestId('valor-hora')).toHaveTextContent('20:30');

    fireEvent.change(input, { target: { value: '12:15 AM' } });
    expect(input).toHaveValue('00h15');
    expect(screen.getByTestId('valor-hora')).toHaveTextContent('00:15');
  });

  it('não inventa 20h00 ao colar 08: PM sem minutos', () => {
    render(<CampoHoraControlado />);

    const input = screen.getByLabelText('Hora');
    fireEvent.change(input, { target: { value: '08: PM' } });

    expect(input).not.toHaveValue('20h00');
    expect(screen.getByTestId('valor-hora')).toHaveTextContent('');
  });

  it('reexibe a emissão quando o pai recusa a primeira edição e o valor é repetido', () => {
    const aoMudar = vi.fn();
    render(<CampoHoraBR label="Hora" valor="08:00" aoMudar={aoMudar} />);

    const input = screen.getByLabelText('Hora');
    fireEvent.change(input, { target: { value: '09:30' } });
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect(aoMudar).toHaveBeenLastCalledWith('09:30');
    expect(input).toHaveValue('09h30');

    fireEvent.change(input, { target: { value: '09:30' } });
    expect(aoMudar).toHaveBeenCalledTimes(2);
    expect(aoMudar).toHaveBeenLastCalledWith('09:30');
  });

  it('exibe mensagem de validade nativa apenas para texto não vazio e inválido', () => {
    render(<CampoDataControlado required={false} />);

    const input = screen.getByLabelText('Data') as HTMLInputElement;
    expect(input.validity.customError).toBe(false);

    fireEvent.change(input, { target: { value: '31/02/2026' } });
    expect(input.validity.customError).toBe(true);
    expect(input.validationMessage).toBe('Informe uma data válida no formato dd/mm/aaaa');

    fireEvent.change(input, { target: { value: '' } });
    expect(input.validity.customError).toBe(false);
    expect(input.validationMessage).toBe('');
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

  it('sincroniza o texto exibido quando o valor ISO da data muda externamente', () => {
    const { rerender } = render(
      <CampoDataBR label="Data" valor="2026-03-05" aoMudar={() => {}} />,
    );
    expect(screen.getByLabelText('Data')).toHaveValue('05/03/2026');

    rerender(<CampoDataBR label="Data" valor="2026-03-06" aoMudar={() => {}} />);
    expect(screen.getByLabelText('Data')).toHaveValue('06/03/2026');
  });

  it('sincroniza o texto exibido quando o valor ISO da hora muda externamente', () => {
    const { rerender } = render(
      <CampoHoraBR label="Hora" valor="08:00" aoMudar={() => {}} />,
    );
    expect(screen.getByLabelText('Hora')).toHaveValue('08h00');

    rerender(<CampoHoraBR label="Hora" valor="19:30" aoMudar={() => {}} />);
    expect(screen.getByLabelText('Hora')).toHaveValue('19h30');
  });
});
