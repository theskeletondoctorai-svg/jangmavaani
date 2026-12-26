import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { visualizer } from 'rollup-plugin-visualizer';

// Both Vite servers forward relative API calls and WebSocket upgrades to local Wrangler.
// Preserve the browser Host/Origin, including an HTTPS preview's public hostname.
const apiProxy = { '/api': { target: process.env.JV_WORKER_ORIGIN || 'http://127.0.0.1:8787', ws: true } };

export default defineConfig(({ mode }) => ({
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  plugins: [
    {
      name: 'standalone-fonts',
      apply: 'build',
      enforce: 'post',
      generateBundle(_, bundle) {
        // Public SEO pages bypass Vite's HTML transform. Share the main entry's font CSS.
        const css = Object.keys(bundle).find((file) => /^assets\/fonts-[\w-]+\.css$/.test(file));
        if (!css) this.error('Missing bundled font stylesheet');
        for (const page of ['ash', 'chess', 'german', 'rooms']) {
          const fileName = page + '/index.html';
          const html = readFileSync('public/' + fileName, 'utf8');
          this.emitFile({ type: 'asset', fileName, source: html.replace('/src/styles/fonts.css', '/' + css) });
        }
      },
    },
    tailwindcss(),
    {
      name: 'studio-vendor-palette',
      enforce: 'pre',
      transform(source, id) {
        if (/node_modules\/three\/(build\/three\.core|src\/math\/Color)\.js$/.test(id)) {
          return source.replace(/'(?:[a-z]*pink|[a-z]*magenta|mistyrose|fuchsia)'\s*:\s*0x[0-9A-F]+,?\s*/gi, '');
        }
        if (id.endsWith('/three/build/three.module.js')) {
          return source.replace(/\bR2\b/g, 'gradientCross');
        }
        if (id.endsWith('/gsap/gsap-core.js')) {
          return source.replace(/^\s*pink:\s*\[[^\]]*\],/m, '');
        }
      },
    },
    ...(mode === 'analyze'
      ? [
          visualizer({
            filename: 'dist/stats.html',
            gzipSize: true,
            brotliSize: true,
            open: false,
          }),
        ]
      : []),
  ],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    sourcemap: false,
    rollupOptions: {
      input: { index: 'index.html', fonts: 'src/styles/fonts.css' },
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
}));
