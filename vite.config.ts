import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { visualizer } from 'rollup-plugin-visualizer';

export default defineConfig(({ mode }) => ({
  plugins: [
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
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
}));
