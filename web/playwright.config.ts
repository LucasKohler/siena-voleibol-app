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

// Relatório da execução (tarefa 7.2): o runner define SIENA_E2E_REPORT_FILE
// dentro do diretório temporário da própria execução; o JSON bruto gravado
// ali é insumo interno (removido no finally) para o relatório reduzido e
// sanitizado do pacote (por cenário/navegador e `verificar.mjs --resultados`),
// sem config, stdout/stderr, bytes inline de anexos ou caminhos. Sem a
// variável (execução direta), fica só a linha no console.
const reportFile = process.env.SIENA_E2E_REPORT_FILE;
const ignorarVisuais = process.env.SIENA_E2E_IGNORAR_VISUAIS === '1';

export default defineConfig({
  testDir: './e2e',
  ...(ignorarVisuais ? { testIgnore: [/visual(?:-[^/\\]+)?\.spec\.ts$/] } : {}),
  outputDir: process.env.SIENA_E2E_OUTPUT_DIR ?? 'test-results',
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: reportFile
    ? [['line'], ['json', { outputFile: reportFile }]]
    : [['line']],
  use: {
    baseURL: origem.origin,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    // Projeto original (Chromium móvel, Pixel 7): sem testMatch, segue
    // descobrindo a suíte inteira como antes — o escopo e a seleção
    // existentes (smoke, massa, pilotos visuais 2.1, matriz) não mudam.
    {
      name: 'chromium',
      use: { ...devices['Pixel 7'] },
    },
    // Tarefa 2.2: os projetos novos nascem restritos ao spec transversal
    // de responsividade/navegação. Nenhum spec anterior passa a rodar
    // neles (a seleção dos pilotos visuais continua só no Chromium móvel),
    // e o spec novo é o único que ganha execuções em desktop e WebKit.
    {
      name: 'chromium-desktop',
      testMatch: /responsividade-navegacao\.spec\.ts$/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'webkit-mobile',
      testMatch: /responsividade-navegacao\.spec\.ts$/,
      use: { ...devices['iPhone 13'] },
    },
  ],
});
