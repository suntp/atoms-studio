import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { SourceFile } from '../shared/types.ts';

export const reactComponent = 'src/App.tsx';
export const reactEntry = 'src/main.tsx';
export const reactRoot = 'atoms-react-root';
export const reactRuntimeGlobal = '__atomsReactPackages';
export const reactPackages = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'] as const;

export const reactPage = '<div id="' + reactRoot + '"></div>';
export const reactMain = `import { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';

const mount = document.getElementById('${reactRoot}')!;
function PreviewApp() {
  useLayoutEffect(() => {
    mount.dataset.atomsMounted = 'true';
  }, []);
  return <App />;
}

createRoot(mount).render(<PreviewApp />);
`;

export const maxRuntimeBytes = 320_000;
const manifest = readFileSync(new URL('./templates/react/package.json', import.meta.url), 'utf8');
export const reactManifest = JSON.parse(manifest) as { dependencies: Record<string, string> };
export const reactExportFiles: SourceFile[] = [
  { path: 'package.json', content: manifest },
  {
    path: 'package-lock.json',
    content: readFileSync(new URL('./templates/react/package-lock.json', import.meta.url), 'utf8'),
  },
];

const require = createRequire(import.meta.url);
let bundled: Promise<{ id: string; script: string }> | undefined;
export function reactPreviewRuntime() {
  return (bundled ??= (async () => {
    for (const [name, expected] of Object.entries(reactManifest.dependencies)) {
      if (require(name + '/package.json').version !== expected)
        throw new Error('React preview and export dependencies differ for ' + name);
    }
    const bundle = await build({
      stdin: {
        contents:
          'module.exports = {' +
          reactPackages
            .map((name) => JSON.stringify(name) + ': require(' + JSON.stringify(name) + ')')
            .join(',') +
          '};',
        sourcefile: 'atoms-react-runtime.js',
        resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
      globalName: reactRuntimeGlobal,
      define: { 'process.env.NODE_ENV': '"production"' },
      minify: true,
      logLevel: 'silent',
      legalComments: 'inline',
      target: 'es2022',
    });
    const script = bundle.outputFiles[0].text;
    if (Buffer.byteLength(script) > maxRuntimeBytes)
      throw new Error('React runtime exceeds its size limit');
    return { id: createHash('sha256').update(script).digest('hex'), script };
  })().catch((error) => {
    bundled = undefined;
    throw error;
  }));
}
