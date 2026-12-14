import { devices, defineConfig } from '@playwright/test';

// Configuração do E2E local contra a stack descartável do runner
// (scripts/testar-e2e.ps1): PostgreSQL migrado, API Go padrão e Next em
// produção (`next build` + `next start`) na mesma origem, com /api
// encaminhado pelo rewrite de web/next.config.ts.
//
// A base URL e a pasta de saída vêm do ambiente da execução justamente para
// não haver valor padrão silencioso: rodar `playwright test` fora do runner
// falha aqui em vez de voltar por engano a uma stack de desenvolvimento ou a
// qualquer serviço externo. Nenhum segredo fica neste arquivo; a conta
// sintética do smoke chega por SIENA_E2E_ADMIN_* apenas no processo do teste.

const baseURL = process.env.SIENA_E2E_BASE_URL;
if (!baseURL) {
  throw new Error(
    'SIENA_E2E_BASE_URL ausente: rode o E2E por scripts/testar-e2e.ps1, que provisiona a stack descartável.',
  );
}

const origem = new URL(baseURL);
if (origem.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(origem.hostname)) {
  throw new Error('SIENA_E2E_BASE_URL precisa ser uma origem HTTP de loopback da execução.');
}

export default defineConfig({
  testDir: './e2e',
  outputDir: process.env.SIENA_E2E_OUTPUT_DIR ?? 'test-results',
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['line']],
  use: {
    baseURL: origem.origin,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Pixel 7'] },
    },
  ],
});
