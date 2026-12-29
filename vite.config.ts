import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vitest/config';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** Licence texts of everything that ends up in the site. The licences ask for them to travel with
 *  the code; a package without a licence file fails the build. */
function notices(): string {
  const { dependencies } = JSON.parse(read('package.json')) as { dependencies: Record<string, string> };
  const parts = Object.keys(dependencies).sort().map((name) => {
    const { version, license } = JSON.parse(read(`node_modules/${name}/package.json`)) as { version: string; license: string };
    return `${name} ${version} (${license})\n\n${read(`node_modules/${name}/LICENSE`).trim()}\n`;
  });
  return [`Procedural Earth\n\n${read('LICENSE').trim()}\n\nIt contains the following open-source software.\n`, ...parts].join(`\n${'='.repeat(78)}\n\n`);
}

function licences(): Plugin {
  return {
    name: 'licences',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'licences.txt', source: notices() });
    },
    configureServer(server) {
      server.middlewares.use('/licences.txt', (_, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(notices());
      });
    },
  };
}

/** Link previews need the full address of their picture, which only the publisher knows:
 *  SITE_URL=https://name.github.io/repository npm run build */
function linkPreview(): Plugin {
  const site = process.env.SITE_URL?.replace(/\/*$/, '/') ?? '';
  return {
    name: 'link-preview',
    transformIndexHtml: (html) => html.replaceAll('%SITE%', site).replace(/^.*"og:url" content="" .*\n/m, ''),
  };
}

export default defineConfig({
  // Relative base so the build works from any GitHub Pages sub-path.
  base: './',
  plugins: [licences(), linkPreview()],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 60000, hookTimeout: 60000 },
});
