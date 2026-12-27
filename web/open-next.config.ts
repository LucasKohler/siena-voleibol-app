import { defineCloudflareConfig } from '@opennextjs/cloudflare';
import staticAssetsIncrementalCache from '@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache';

// As páginas prontas saem dos arquivos do próprio deploy: nenhuma tela é
// regenerada depois de publicada, então não é preciso um bucket de cache.
const configuracao = {
  ...defineCloudflareConfig({ incrementalCache: staticAssetsIncrementalCache }),
  buildCommand: 'node scripts/compilar-next-cloudflare.mjs',
};

export default configuracao;
