import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Home } from '../src/Home.tsx';
import { Store } from '../server/store.ts';
import { ProviderEvents } from '../server/provider-events.ts';
import { providerModels } from '../server/config.ts';
import { prepareRequest } from '../server/agent-request.ts';
import { initialRequest } from '../server/routing-context.ts';
import { functionCatalog, routingChoice } from '../server/tool-catalog.ts';
import { agentInstructions, runPrompt } from '../server/prompt.ts';
import { defaultPreferences, tokenLabel } from '../shared/workbench.ts';
import { draftTextTokens } from '../shared/tokenizer.ts';
import { projectContext, windowPercent } from '../shared/context.ts';

const prompt = '生成一份介绍最近一年AI发展的分析报告';
const input = {
  prompt,
  requestId: 'first',
  baseId: null,
  choice: 'default' as const,
  model: 'gpt-6.2-sol' as const,
};

test('new-chat estimate counts the same initial instructions, plugin descriptions and complete tool definitions as the SDK request', async (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  new ProviderEvents(db);
  const owner = db.visitor(undefined).id,
    p = db.createProject(owner, '测试'),
    prefs = defaultPreferences();
  const home = db.contextMeter(null, prefs, prefs.defaultModel),
    first = db.contextMeter(p.id, prefs, prefs.defaultModel);
  assert.deepEqual(first, home);
  const noop = () => {};
  const renderGauge = (draft: string) => {
    const html = renderToStaticMarkup(
      createElement(Home, {
        initialContext: home,
        projects: [],
        prefs,
        files: [],
        setFiles: noop,
        catalog: { defaultId: input.model, available: [input.model] },
        choice: 'default',
        setChoice: noop,
        prompt: draft,
        setPrompt: noop,
        busy: false,
        open: noop,
        submit: noop,
        focusTick: 0,
      }),
    );
    return html.match(/aria-label="会话上下文"[^]*?<\/button>/)?.[0] ?? '';
  };
  assert.ok(renderGauge('').includes(tokenLabel(home.used) + ' / 400K'));
  const loading = renderGauge('本地分词器尚未就绪');
  assert.ok(loading.includes('aria-busy="true"') && loading.includes('≈' + tokenLabel(home.used)));
  assert.equal(home.lastInput, null);
  const cost = { text: draftTextTokens(prompt, []), images: 0 },
    projected = projectContext(home.next!, input.model, home.max, cost);
  assert.ok(
    home.used > 1000 &&
      projected.setup.system > 200 &&
      projected.setup.tools > 50 &&
      projected.setup.plugins > 0,
  );
  assert.equal(projected.setup.pluginCount, prefs.installed.length);
  const funcs = functionCatalog(db, prefs.installed);
  assert.deepEqual(projected.setup.toolNames, [...funcs.map((t) => t.name), 'web_search']);
  assert.ok(projected.setup.toolNames.includes('checkApp') && projected.setup.toolNames.includes('read'));
  assert.ok(projected.setup.plugins > 90);
  assert.equal(projected.parts.skills, projected.setup.plugins);

  assert.equal(projected.used, home.used + cost.text);
  assert.equal(windowPercent(projected.used, 400000).pct, (projected.used * 100) / 400000);
  const id = db.admit(owner, p.id, input),
    r = db.pending()[0];
  assert.equal(db.contextMeter(p.id, prefs, input.model).used, projected.used);
  const originalText = runPrompt(id, db.envelope(p.id, null, id, prompt, [], home.max));
  const model = providerModels.getModel('openai', input.model)!;
  let measured = 0;
  await providerModels
    .streamSimple(
      model,
      {
        messages: [
          {
            role: 'system',
            content: '',
            sections: {
              instructions: '<instructions>\n' + agentInstructions(prefs.installed) + '\n</instructions>',
            },
            toolsAdded: funcs,
            timestamp: 1,
          },
          { role: 'user', content: [{ type: 'text', text: originalText }], timestamp: 2 },
        ],
      },
      {
        apiKey: 'sk-offline-context-fixture',
        reasoning: 'high',
        onPayload: (raw) => {
          const { body } = prepareRequest(db, r, raw as Record<string, unknown>);
          const rawFns = (
            raw as {
              tools: { type: string; name: string; description: string; parameters: { type: string } }[];
            }
          ).tools;
          assert.equal(rawFns.length, funcs.length);
          assert.ok(rawFns.every((t) => t.description && t.parameters.type === 'object'));
          const actualTools = body.tools as { type: string; name?: string }[];
          assert.deepEqual(
            actualTools.filter((t) => t.type === 'function'),
            rawFns,
          );
          assert.deepEqual(actualTools.at(-1), { type: 'web_search' });
          assert.deepEqual(body.tool_choice, routingChoice(true));
          const example = initialRequest(db, input.model, prefs.installed, [], prompt);
          const actualInput = JSON.stringify(body.input).replaceAll(
            id,
            '864b3d21-4a70-46b9-a382-cd761e90fb54',
          );
          assert.deepEqual(JSON.parse(actualInput), example.input);
          assert.deepEqual(body.tools, example.tools);
          assert.equal(body.instructions, example.instructions);
          measured = db.contextMeter(p.id, prefs, input.model).used;
          throw Error('offline transport fixture');
        },
        fetch: async () => {
          throw Error('unexpected network');
        },
      },
    )
    .result();
  assert.ok(
    measured > 0 && Math.abs(measured - projected.used) <= 10,
    'preview and wire differ: ' + projected.used + ' / ' + measured,
  );
  db.settleAttempt(r, r.model, { input: 1100, cacheRead: 150, cacheWrite: 0, output: 15 }, false);
  const active = db.contextMeter(p.id, prefs, r.model);
  assert.equal(active.used, 1265);
  assert.equal(active.lastInput, 1250);
  assert.equal(active.cached, 150);
  assert.equal(active.cacheRate, 150 / 1250);
  assert.equal(
    Object.values(active.parts!).reduce((a, b) => a + b, 0),
    active.used,
  );
  assert.equal(active.parts!.mcp, 0);
  assert.equal(active.next, undefined);
  db.answer(r, '继续讨论。');
  db.drain(id);
  const next = db.contextMeter(p.id, prefs, r.model);
  assert.equal(next.lastInput, 1250);
  assert.equal(next.next!.recentTurns.length, 1);
  assert.ok(next.used > home.used);
  db.admit(owner, p.id, { ...input, requestId: 'second' });
  const second = db.pending()[0];
  db.reserve(second, 500, true);
  const pending = db.contextMeter(p.id, prefs, r.model);
  assert.equal(pending.used, 500);
  assert.equal(pending.lastInput, 1250);
  assert.equal(pending.cached, 150);
  db.settleAttempt(second, r.model, { input: 100, cacheRead: 600, cacheWrite: 0, output: 20 }, false);
  assert.equal(db.contextMeter(p.id, prefs, r.model).cacheRate, 750 / 1950);
});

test('draft sizing uses text and image inputs, frozen history limits, and the current enabled plugins', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const prefs = defaultPreferences(),
    meter = db.contextMeter(null, prefs, prefs.defaultModel);
  const noPlugins = db.contextMeter(null, { ...prefs, installed: [] }, prefs.defaultModel);
  assert.equal(noPlugins.next!.setup[prefs.defaultModel].pluginCount, 0);
  assert.ok(noPlugins.used < meter.used);
  const owner = db.visitor(undefined).id,
    p = db.createProject(owner, '窗口切换');
  const id = db.admit(owner, p.id, input);
  db.answer(db.pending()[0], ' x'.repeat(5200));
  db.drain(id);
  const limited = defaultPreferences();
  for (const policy of Object.values(limited.models)) policy.context = 8192;
  assert.equal(db.contextMeter(p.id, limited, input.model).next!.recentTurns.length, 1);
  assert.match(db.memory(p.id, '', 500)[0].assistant, /历史节选/);
  limited.models['gpt-6.2-astra'].context = 32000;
  const expanded = db.contextMeter(p.id, limited, input.model).next!;
  assert.equal(expanded.recentTurns.length, 1);
  assert.equal(projectContext(expanded, input.model, 8192).turns, 0);
  const code = 'const 名称 = "📚";\n'.repeat(15);
  const text = draftTextTokens(code, [{ name: '摘要.txt', text: '资料'.repeat(40) }]);
  assert.ok(text > draftTextTokens(code, []));
  const next = { ...meter.next!, recentTurns: [900, 800, 700] };
  const estimate = projectContext(next, input.model, 8192, { text, images: 0 });
  assert.equal(estimate.turns, 3);
  const large = projectContext(next, input.model, 8192, { text: 3100, images: 1 });
  assert.equal(large.turns, 0);
  assert.equal(large.draftTokens, 5300);
  assert.equal(windowPercent(1, 400000).used, '<0.1%');
});
