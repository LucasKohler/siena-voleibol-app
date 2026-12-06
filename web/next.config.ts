import path from 'node:path';
import type { NextConfig } from 'next';

// O Next roda com o diretório atual em web/; a raiz do monorepo é o pai.
const raiz = path.resolve(process.cwd(), '..');

const nextConfig: NextConfig = {
  turbopack: {
    root: raiz,
  },
  outputFileTracingRoot: raiz,
  async rewrites() {
    const apiUrl = (process.env.API_URL || 'http://localhost:8080').replace(/\/+$/, '');
    return [
      {
        source: '/api/:path*',
        destination: `${apiUrl}/api/:path*`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/sw.js',
        headers: [{ key: 'Cache-Control', value: 'no-cache' }],
      },
    ];
  },
};

export default nextConfig;
