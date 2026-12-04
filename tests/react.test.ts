import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide } from '../server/delivery.ts';
import { prepareRequest } from '../server/agent-request.ts';
import { applicationFiles, compileProject } from '../server/source-project.ts';
import { reactPreviewRuntime } from '../server/react-template.ts';
import { Store } from '../server/store.ts';
import { diagnose } from '../server/validation.ts';

const files = [
  {
    path: 'src/App.tsx',
    content: `import { useState } from 'react';
import { CounterLabel } from './components/CounterLabel';
export default function App() {
  const [n, set] = useState<number>(0);
  return <button onClick={() => set(n + 1)}><CounterLabel count={n} /></button>;
}`,
  },
  {
    path: 'src/components/CounterLabel.tsx',
    content:
      'export function CounterLabel({ count }: { count: number }) { return <strong>计数 {count}</strong>; }',
  },
  { path: 'src/styles.css', content: 'button { padding: 1rem; }' },
];

test('React versions keep their runtime, editable TSX, export manifest and data across revisions', async (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id,
    project = db.createProject(owner, 'React 计数').id;
  const input = { choice: 'default' as const, model: 'gpt-6.2-sol' as const };
  const pending = () => db.pending()[0];
  db.admit(owner, project, {
    ...input,
    requestId: 'first',
    prompt: '用 React + TypeScript 构建计数器',
    baseId: null,
  });
  db.chooseDelivery(pending(), decide(db.delivery(pending())!, 'website', 'default', [], true, 'react'));
  assert.equal(db.framework(pending()), 'react');
  const { body } = prepareRequest(db, pending(), {
    input: [],
    tools: ['chooseDeliverable', 'writeAppFiles', 'checkApp'].map((name) => ({ type: 'function', name })),
  });
  assert.match(String(body.instructions), /src\/App\.tsx/);

  const runtime = await reactPreviewRuntime();
  const app = await compileProject('React 计数', '组件化预览', files, [], runtime.id);
  assert.deepEqual(diagnose(app), []);
  assert.match(app.js, /计数/);
  assert.ok(Buffer.byteLength(app.js) < Buffer.byteLength(runtime.script));
  db.rememberPreviewRuntime(runtime);
  const r = pending(),
    v1 = db.commit(r, db.stage(r, app));
  db.saveState(owner, v1, { count: 3 }, 0);
  db.drain(r.id);
  const { artifact } = db.version(owner, v1);
  assert.equal(artifact.source?.reactRuntime, runtime.id);
  assert.deepEqual(applicationFiles(artifact.source!), files);
  const exported = new Map(artifact.source!.files.map((f) => [f.path, f.content]));
  assert.match(exported.get('src/main.tsx')!, /createRoot/);
  assert.match(exported.get('src/atoms/boot.js')!, /main\.tsx/);
  const manifest = JSON.parse(exported.get('package.json')!);
  const lock = JSON.parse(exported.get('package-lock.json')!);
  assert.equal(manifest.dependencies.react, lock.packages[''].dependencies.react);
  const preview = db.renderableArtifact(artifact);
  assert.ok(preview.js.startsWith(runtime.script));
  assert.ok(preview.js.endsWith(app.js));

  const v2 = db.editPreview(owner, v1, 'style', [
    {
      selector: '#app #atoms-react-root > button:nth-of-type(1)',
      styles: { 'background-color': '#112233' },
    },
  ]);
  assert.equal(db.version(owner, v2).artifact.source?.reactRuntime, runtime.id);
  db.admit(owner, project, { ...input, requestId: 'next', prompt: '把按钮变大', baseId: v2 });
  db.chooseDelivery(pending(), decide(db.delivery(pending())!, 'website', 'webpage', [], true));
  assert.equal(db.framework(pending()), 'react');
  assert.deepEqual(db.baseState(pending()), { count: 3 });
});

test('TSX is enabled only on the React template and other packages remain outside the resolver', async () => {
  await assert.rejects(compileProject('React', '', files), /需要 React \+ TypeScript 模板/);
  const runtime = await reactPreviewRuntime();
  const app = files[0];
  await assert.rejects(
    compileProject(
      'React',
      '',
      [{ ...app, content: "import 'lodash';\n" + app.content }, ...files.slice(1)],
      [],
      runtime.id,
    ),
    /无法导入 lodash/,
  );
});
