import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { validEdits } from '../shared/visual.ts';
import { build, type Loader } from 'esbuild';
import type { Artifact, ProjectSource, SourceFile, VisualEdit } from '../shared/types.ts';
import {
  reactComponent,
  reactEntry,
  reactExportFiles,
  reactMain,
  reactPackages,
  reactPage,
  reactRuntimeGlobal,
} from './react-template.ts';

const visualLayer = readFileSync(new URL('../shared/visual-layer.js', import.meta.url), 'utf8');
const pathPattern = /^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:html|css|js|ts|tsx|json)$/;
const entries = ['src/page.html', 'src/styles.css', 'src/main.ts'];
const generated = new Set([
  'src/atoms/env.d.ts',
  'src/atoms/app.json',
  'src/atoms/boot.js',
  'src/atoms/visual.js',
  'src/atoms/visual-edits.json',
  'src/atoms/storage.js',
]);
const storage = `import metadata from './app.json';
document.title = metadata.title;
const key = 'atoms:' + metadata.project + ':' + location.pathname;
const load = async () => JSON.parse(localStorage.getItem(key) || '{"value":{},"rev":0}');
let tail = Promise.resolve();
function serial(fn) {
  const task = tail.then(fn);
  tail = task.catch(() => {});
  return task;
}
async function write(value, rev) {
  const result = { value, rev: rev + 1 };
  localStorage.setItem(key, JSON.stringify(result));
  return result;
}
window.atoms = { state: {
  load,
  save: (value, expected) => serial(async () => {
    const current = await load();
    if (current.rev !== expected) throw Error('数据已更新');
    return write(value, current.rev);
  }),
  update: fn => serial(async () => {
    const current = await load();
    return write(fn(current.value), current.rev);
  })
} };
`;
export function applicationFiles(source: ProjectSource) {
  return source.files.filter(
    (f) =>
      pathPattern.test(f.path) &&
      !generated.has(f.path) &&
      !(source.reactRuntime && (f.path === entries[0] || f.path === reactEntry)),
  );
}
export function packSource(
  files: SourceFile[],
  edits: VisualEdit[] = [],
  classic = false,
  reactRuntime?: string,
): ProjectSource {
  const boot =
    [
      "import './storage.js';",
      "import page from '../page.html?raw';",
      "import '../styles.css';",
      "import installVisualLayer from './visual.js';",
      "import edits from './visual-edits.json';",
      "const root = document.getElementById('app');",
      'root.innerHTML = page;',
      'installVisualLayer(root, edits);',
      classic
        ? "import program from '../main.ts?raw';\nconst script = document.createElement('script');\nscript.textContent = program;\ndocument.body.append(script);"
        : `void import('../${reactRuntime ? 'main.tsx' : 'main.ts'}');`,
    ].join('\n') + '\n';
  const wrappers: SourceFile[] = [
    {
      path: 'index.html',
      content:
        '<!doctype html>\n<html lang="zh-CN">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>Atoms App</title>\n  <style>*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif}button,input,select,textarea{font:inherit}</style>\n</head>\n<body>\n  <div id="app"></div>\n  <script type="module" src="./src/atoms/boot.js"></script>\n</body>\n</html>\n',
    },
    ...(reactRuntime
      ? reactExportFiles
      : [
          {
            path: 'package.json',
            content:
              JSON.stringify(
                {
                  name: 'atoms-generated-app',
                  private: true,
                  type: 'module',
                  scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
                  devDependencies: { vite: '7.3.8' },
                },
                null,
                2,
              ) + '\n',
          },
        ]),
    {
      path: 'tsconfig.json',
      content:
        JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'ESNext',
              moduleResolution: 'Bundler',
              lib: ['ES2022', 'DOM', 'DOM.Iterable'],
              strict: true,
              allowJs: true,
              resolveJsonModule: true,
              noEmit: true,
              types: ['vite/client'],
              ...(reactRuntime && { jsx: 'react-jsx', isolatedModules: true, allowImportingTsExtensions: true }),
            },
            include: ['src'],
          },
          null,
          2,
        ) + '\n',
    },
    {
      path: 'src/atoms/env.d.ts',
      content: `type AtomsSnapshot<T> = { value: T; rev: number };
interface Window {
  atoms: { state: {
    load<T = Record<string, any>>(): Promise<AtomsSnapshot<T>>;
    save<T>(value: T, expected: number): Promise<AtomsSnapshot<T>>;
    update<T = Record<string, any>>(fn: (value: T) => T): Promise<AtomsSnapshot<T>>;
  } };
}
`,
    },
    {
      path: 'src/atoms/app.json',
      content: JSON.stringify({ title: 'Atoms App', project: 'standalone' }, null, 2) + '\n',
    },
    { path: 'src/atoms/boot.js', content: boot },
    { path: 'src/atoms/storage.js', content: storage },
    { path: 'src/atoms/visual.js', content: 'export default ' + visualLayer },
    { path: 'src/atoms/visual-edits.json', content: JSON.stringify(edits, null, 2) + '\n' },
  ];
  return { files: [...wrappers, ...files], edits, ...(reactRuntime && { reactRuntime }) };
}
export function sourceOf(a: Artifact): ProjectSource {
  return (
    a.source ??
    packSource(
      entries.map((path, i) => ({ path, content: [a.html, a.css, a.js][i] })),
      [],
      true,
    )
  );
}
export function versionSource(a: Artifact, project: string): ProjectSource {
  const source = sourceOf(a);
  return {
    ...source,
    files: source.files.map((f) =>
      f.path === 'src/atoms/app.json'
        ? { ...f, content: JSON.stringify({ title: a.title, project }, null, 2) + '\n' }
        : f,
    ),
  };
}
export function withVisualEdits(source: ProjectSource, edits: VisualEdit[]): ProjectSource {
  return {
    ...source,
    files: source.files.map((f) =>
      f.path === 'src/atoms/visual-edits.json' ? { ...f, content: JSON.stringify(edits, null, 2) + '\n' } : f,
    ),
    edits,
  };
}
export function validateSourceFiles(files: SourceFile[]) {
  if (!Array.isArray(files) || files.length > 48 || Buffer.byteLength(JSON.stringify(files)) > 105000)
    throw Error('项目最多 48 个源文件、105 KB。');
  const paths = new Set<string>();
  for (const f of files) {
    if (!f || typeof f.path !== 'string' || typeof f.content !== 'string')
      throw Error('文件需要 path 和 content。');
    if (paths.has(f.path)) throw Error('同一批文件重复提交了 ' + f.path.slice(0, 150));
    if (f.path === 'src/atoms/visual-edits.json') {
      if (!validEdits(JSON.parse(f.content))) throw Error('预览编辑文件无效。');
    } else if (f.path.length > 150 || !pathPattern.test(f.path) || f.path.startsWith('src/atoms/')) {
      throw Error(
        '不支持的源文件路径 ' +
          f.path.slice(0, 150) +
          '。使用 src/ 下的本地 .ts/.tsx/.js/.css/.html/.json 文件。',
      );
    }
    paths.add(f.path);
  }
}

export function mergeSourceFiles(base: SourceFile[], changes: SourceFile[]) {
  validateSourceFiles(changes);
  const files = new Map([...base, ...changes].map((file) => [file.path, file]));
  const merged = [...files.values()];
  validateSourceFiles(merged);
  return merged;
}
export async function compileProject(
  title: string,
  summary: string,
  files: SourceFile[],
  edits: VisualEdit[] = [],
  reactRuntime?: string,
): Promise<Artifact> {
  validateSourceFiles(files);
  const overrides = files.find((f) => f.path === 'src/atoms/visual-edits.json');
  if (overrides) {
    edits = JSON.parse(overrides.content);
    files = files.filter((f) => f !== overrides);
  }
  if (reactRuntime) {
    // The host owns the mount and bootstrap. The builder supplies the default App component.
    files = [
      ...files.filter((f) => ![entries[0], entries[2], reactEntry].includes(f.path)),
      { path: entries[0], content: reactPage },
      { path: reactEntry, content: reactMain },
    ];
  } else if (files.some((f) => f.path.endsWith('.tsx'))) {
    throw Error('当前任务使用原生模板。.tsx 文件需要 React + TypeScript 模板。');
  }
  const contents = new Map(files.map((f) => [f.path, f.content]));
  const required = reactRuntime ? [reactComponent, entries[1]] : entries;
  if (required.some((p) => !contents.has(p))) throw Error('需要 ' + required.join('、'));
  const result = await build({
    entryPoints: [reactRuntime ? reactEntry : entries[2], entries[1]],
    bundle: true,
    write: false,
    outdir: 'build',
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    logLevel: 'silent',
    legalComments: 'none',
    charset: 'utf8',
    jsx: reactRuntime ? 'automatic' : 'transform',
    plugins: [
      {
        name: 'project-files',
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) => {
            const raw = args.path.endsWith('?raw'),
              path = raw ? args.path.slice(0, -4) : args.path;
            if (reactRuntime && !raw && reactPackages.some((name) => name === path))
              return { path, namespace: 'atoms-react' };
            if (args.kind !== 'entry-point' && !path.startsWith('./') && !path.startsWith('../'))
              return {
                errors: [{ text: reactRuntime
                  ? 'React 模板只支持项目内模块和预装的 React 包，无法导入 ' + path
                  : '只支持项目内的相对导入 ' + path }],
              };
            const resolved =
              args.kind === 'entry-point'
                ? posix.normalize(path)
                : posix.join(posix.dirname(args.importer), path);
            const candidate = [
              resolved,
              ...['.ts', '.tsx', '.js', '.json', '/index.ts', '/index.tsx', '/index.js'].map((ext) => resolved + ext),
            ].find((f) => contents.has(f));
            return candidate
              ? { path: candidate, namespace: raw ? 'project-raw' : 'project' }
              : { errors: [{ text: '找不到项目文件 ' + resolved }] };
          });
          api.onLoad({ filter: /.*/, namespace: 'atoms-react' }, (a) => ({
            contents: 'module.exports = globalThis.' + reactRuntimeGlobal + '[' + JSON.stringify(a.path) + '];',
            loader: 'js',
          }));
          api.onLoad({ filter: /.*/, namespace: 'project-raw' }, (a) => ({
            contents: contents.get(a.path),
            loader: 'text',
          }));
          api.onLoad({ filter: /.*/, namespace: 'project' }, (a) => ({
            contents: contents.get(a.path),
            loader: (posix.extname(a.path) === '.html' ? 'text' : posix.extname(a.path).slice(1)) as Loader,
          }));
        },
      },
    ],
  });
  return {
    title,
    summary,
    html: contents.get(entries[0])!,
    css: result.outputFiles
      .filter((f) => f.path.endsWith('.css'))
      .sort((a, b) => Number(b.path.endsWith('/styles.css')) - Number(a.path.endsWith('/styles.css')))
      .map((f) => f.text)
      .join('\n'),
    js: result.outputFiles.find((f) => f.path.endsWith('.js'))!.text,
    source: packSource(files, edits, false, reactRuntime),
  };
}
