import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { visualizer } from 'rollup-plugin-visualizer';

/**
 * Perf: Fontsource ships one @font-face per unicode subset (cyrillic, greek, vietnamese...).
 * This site is en-IN/de — keep only latin + latin-ext faces so the browser never even
 * considers downloading the rest, and drop italic faces (unused).
 */
const latinOnlyFonts = {
  name: 'latin-only-fonts',
  enforce: 'pre' as const,
  transform(source: string, id: string) {
    if (!/node_modules\/@fontsource-variable\/[^/]+\/(index|wght)\.css$/.test(id)) return null;
    // Split into @font-face blocks and keep only latin / latin-ext normal faces
    return source.replace(/\/\* ([a-z-]+)-wght-(normal|italic) \*\/\n@font-face\s*\{[^}]*\}\n*/g, (full, subset, style) => {
      if (style !== 'normal') return '';
      if (subset.endsWith('-latin') || subset.endsWith('-latin-ext')) return full;
      return '';
    });
  },
};

export default defineConfig(({ mode }) => ({
  plugins: [
    latinOnlyFonts,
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
