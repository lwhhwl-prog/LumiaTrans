import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

const rootDir = import.meta.dirname;

function buildExtensionWorkersPlugin() {
  return {
    name: 'lumina-mv3-workers-and-manifest',
    apply: 'build' as const,
    async closeBundle(error?: Error): Promise<void> {
      if (error) return;
      const distDir = path.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      // 1. Copy manifest.json to dist/
      const manifestSrc = path.resolve(rootDir, 'manifest.json');
      if (fs.existsSync(manifestSrc)) {
        fs.copyFileSync(manifestSrc, path.resolve(distDir, 'manifest.json'));
      }

      // 2. Build MV3 Service Worker (ESM, self-contained)
      await esbuild.build({
        entryPoints: [path.resolve(rootDir, 'src/background/index.ts')],
        outfile: path.resolve(distDir, 'background.js'),
        bundle: true,
        format: 'esm',
        platform: 'browser',
        target: ['chrome116'],
        minify: true,
        sourcemap: false,
        define: {
          'process.env.NODE_ENV': '"production"',
        },
        alias: {
          '@': path.resolve(rootDir, 'src'),
        },
      });

      // 3. Build Zero-Framework Content Script (IIFE, zero React deps)
      await esbuild.build({
        entryPoints: [path.resolve(rootDir, 'src/content/index.ts')],
        outfile: path.resolve(distDir, 'content.js'),
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: ['chrome116'],
        minify: true,
        sourcemap: false,
        define: {
          'process.env.NODE_ENV': '"production"',
        },
        alias: {
          '@': path.resolve(rootDir, 'src'),
        },
      });

      // 4. Build Offscreen Audio Controller (ESM)
      await esbuild.build({
        entryPoints: [path.resolve(rootDir, 'src/offscreen/offscreen.ts')],
        outfile: path.resolve(distDir, 'offscreen.js'),
        bundle: true,
        format: 'esm',
        platform: 'browser',
        target: ['chrome116'],
        minify: true,
        sourcemap: false,
        alias: {
          '@': path.resolve(rootDir, 'src'),
        },
      });

      // 5. Copy offscreen.html to dist/offscreen.html
      const offscreenHtmlSrc = path.resolve(rootDir, 'src/offscreen/offscreen.html');
      if (fs.existsSync(offscreenHtmlSrc)) {
        fs.copyFileSync(offscreenHtmlSrc, path.resolve(distDir, 'offscreen.html'));
      }
    },
  };
}

export default defineConfig(() => {
  return {
    base: './',
    plugins: [react(), tailwindcss(), buildExtensionWorkersPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, 'src'),
      },
    },
    build: {
      target: 'es2022',
      cssCodeSplit: true,
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, 'index.html'),
          popup: path.resolve(rootDir, 'popup.html'),
          options: path.resolve(rootDir, 'options.html'),
          vocab: path.resolve(rootDir, 'vocab.html'),
          reader: path.resolve(rootDir, 'reader.html'),
        },
        output: {
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/react-dom/') || id.includes('/react/')) return 'vendor-react';
            if (id.includes('/lucide-react/')) return 'vendor-icons';
            if (id.includes('/idb/')) return 'vendor-idb';
            return undefined;
          },
        },
      },
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
