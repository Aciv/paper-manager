import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const product = JSON.parse(readFileSync(new URL('../product.json', import.meta.url), 'utf8'));
const escapeHTML = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]!);

// Development-only proxy. The production Nginx image proxies /api/ to the Go
// API itself; Vite needs this equivalent rule so relative API paths do not
// fall through to index.html during `npm run dev`.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    define: { __PRODUCT_METADATA__: JSON.stringify(product) },
    plugins: [react(), {
      name: 'product-metadata',
      transformIndexHtml(html) {
        return html.replace(/<title>.*?<\/title>/, `<title>${escapeHTML(product.display_name)}</title>`);
      },
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'product.json', source: JSON.stringify(product) + '\n' });
      },
    }],
    server: {
      proxy: {
        '/api': {
          target: env.VITE_API_PROXY_TARGET || 'http://localhost:8080',
          changeOrigin: true,
        },
      },
    },
  };
});
