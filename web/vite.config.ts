import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'desktop-browser-shims',
      enforce: 'pre',
      resolveId(source, importer) {
        if (
          importer &&
          importer.replace(/\\/g, '/').includes('/harness/desktop/src/') &&
          (source === './app-shared' || source === './app-shared.tsx')
        ) {
          return fileURLToPath(new URL('./src/desktop-app-shared-shim.ts', import.meta.url));
        }
      },
    },
    {
      name: 'private-safe-app-shell',
      generateBundle(_, bundle) {
        // Desktop's answer renderer (Markdown, KaTeX, Mermaid, charts) is several MB of lazy chunks. It loads the first
        // time an answer is shown and is left out of the offline shell; offline, answers show as plain text.
        const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
        const reach = (from: typeof chunks, skip?: string) => {
          const seen = new Set<string>();
          const queue = from.map((c) => c.fileName);
          while (queue.length) {
            const name = queue.pop()!;
            const chunk = bundle[name];
            if (seen.has(name) || name === skip || chunk?.type !== 'chunk') continue;
            seen.add(name);
            queue.push(...chunk.imports, ...chunk.dynamicImports);
          }
          return seen;
        };
        const renderer = chunks.find((c) => c.name === 'chat-answer-render');
        const app = reach(
          chunks.filter((c) => c.isEntry),
          renderer?.fileName,
        );
        const answerOnly = new Set<string>();
        for (const name of renderer ? reach([renderer]) : [])
          if (!app.has(name)) {
            answerOnly.add(name);
            const chunk = bundle[name];
            if (chunk.type === 'chunk') chunk.viteMetadata?.importedCss.forEach((css) => answerOnly.add(css));
          }
        // Document readers and exporters can be large on cellular. Cache only their public build files on first use.
        const documentTools = Object.keys(bundle)
          .filter((name) =>
            /^assets\/(?:pdf-tools|pdf\.worker(?:\.min)?|word-export|document-export|DraftExport|DraftPage|DraftEditor|draft-editor|tiptap|prosemirror|jszip\.min)-.+\.m?js$/.test(
              name,
            ),
          )
          .map((name) => '/' + name);
        const shell = [
          '/',
          '/index.html',
          '/icon.svg',
          '/icon-192.png',
          '/icon-512.png',
          '/icon-180.png',
          '/manifest.webmanifest',
          '/theme.js',
          '/step-symbol-colour.svg',
          '/step-symbol-mono-white.svg',
          ...Object.keys(bundle)
            // Profile pictures load only when shown; the offline shell does not download all 56.
            .filter(
              (n) =>
                /\.(js|css|woff2|webp)$/.test(n) &&
                !/(^|\/)avatar-\d+/.test(n) &&
                !answerOnly.has(n) &&
                !/(?:ReceiptPacketBridge|receipt-packet)/.test(n) &&
                !documentTools.includes('/' + n) &&
                !/(^|\/)KaTeX_/.test(n),
            )
            .map((n) => '/' + n),
        ];
        const template = readFileSync(new URL('./sw-template.js', import.meta.url), 'utf8');
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: template
            .replace('__APP_SHELL__', JSON.stringify(shell))
            .replace('__DOCUMENT_TOOLS__', JSON.stringify(documentTools))
            .replace(
              '__CACHE_VERSION__',
              createHash('sha256')
                .update(JSON.stringify([shell, documentTools]))
                .digest('hex')
                .slice(0, 16),
            ),
        });
      },
    },
  ],
  // Lazy export code would otherwise make the dev server discover these on first use and reload the page.
  optimizeDeps: {
    include: [
      'docx',
      'jszip',
      'mdast-util-from-markdown',
      '@tiptap/react',
      '@tiptap/extension-table',
      '@tiptap/starter-kit',
    ],
  },
  build: {
    chunkSizeWarningLimit: 700,
    // The CSP allows fonts from this site only (font-src 'self'), so small font subsets are never inlined as data URIs.
    assetsInlineLimit: (file) => (/\.(?:woff2?|ttf)$/.test(file) ? false : undefined),
    rollupOptions: {
      output: {
        assetFileNames(asset) {
          // The Workspace nginx serves .js as JavaScript, which module workers require.
          return asset.names.includes('pdf.worker.min.mjs')
            ? 'assets/pdf.worker.min-[hash].js'
            : 'assets/[name]-[hash][extname]';
        },
        manualChunks(id) {
          if (id.includes('pdfjs-dist')) return 'pdf-tools';
          if (id.includes('node_modules/docx/')) return 'word-export';
          // React gets its own chunk: left to the bundler it lands in the tiptap chunk, so every page load fetched
          // the whole rich-text editor (~150 KB gzip) just to get React.
          if (/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return 'react';
          if (/node_modules\/(?:@tiptap\/|prosemirror-)/.test(id)) return 'tiptap';
        },
      },
    },
  },
});
