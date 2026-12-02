import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routingChoice } from '../server/tool-catalog.ts';
import { decide, newDelivery, reportingWindow } from '../server/delivery.ts';
import { prepareRequest } from '../server/agent-request.ts';
import { checkReport, renderReport, reportReferences, type AnalysisReport } from '../server/reports.ts';
import { Store } from '../server/store.ts';
import { diagnose } from '../server/validation.ts';

const prompt = '生成一份介绍最近一年AI发展的分析报告';
test('report delivery takes two distinct evidence passes then requires publication under the chosen format', (t) => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id,
    p = db.createProject(owner, '报告');
  const request = {
    requestId: 'one',
    baseId: null,
    choice: 'default' as const,
    model: 'gpt-6.2-sol' as const,
    prompt,
    timeZone: 'Asia/Taipei',
  };
  const id = db.admit(owner, p.id, request);
  assert.throws(() => db.admit(owner, p.id, { ...request, outputMode: 'text' }));
  const work = () => db.pending()[0];
  const tools = ['chooseDeliverable', 'publishAnalysisReport', 'readVersion', 'commitApp', 'checkApp'].map(
    (name) => ({ type: 'function', name }),
  );
  const next = () => prepareRequest(db, work(), { input: [], tools }).body;
  const settle = (searches: number) =>
    db.settleAttempt(
      work(),
      request.model,
      { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 },
      false,
      undefined,
      searches,
    );
  assert.deepEqual(next().tool_choice, routingChoice(true));
  settle(0);
  const initial = db.delivery(work())!;
  const route = decide(initial, 'analysis_report', 'default', ['核对里程碑', '查找独立评测'], true);
  assert.equal(route.kind, 'report_page');
  assert.equal(decide(initial, 'analysis_report', 'text_only', [], true).kind, 'report');
  assert.equal(decide({ ...initial, mode: 'text' }, 'website', 'webpage', [], true).kind, 'reply');
  assert.equal(decide(initial, 'analysis_report', 'default', [], false).kind, 'page');
  assert.equal(decide(initial, 'answer', 'default', [], true).kind, 'reply');
  assert.equal(decide(initial, 'website', 'default', [], true).kind, 'page');
  db.chooseDelivery(work(), route);
  for (const question of route.questions) {
    const body = next();
    assert.deepEqual(body.tool_choice, { type: 'web_search' });
    assert.ok(JSON.stringify(body.input).includes(question));
    settle(1);
  }
  assert.deepEqual(next().tool_choice, { type: 'function', name: 'publishAnalysisReport' });
  assert.equal(db.researchPasses(id), 2);
  const tw = newDelivery('auto', 'Asia/Taipei', Date.parse('2026-12-01T17:00:00Z'));
  assert.equal(reportingWindow(prompt, tw.asOf), '2025-12-02 至 2026-12-02');
});

test('structured reports cite the collected evidence and render one checked, navigable page', () => {
  const refs = reportReferences(
    [{ title: '一手资料', url: 'https://example.org/record' }],
    ['measurements.csv'],
  );
  const r: AnalysisReport = {
    title: '成果 <img>',
    scope: '对照两组材料',
    conclusion: '两种条件的结果不同。',
    findings: ['准确度', '成本', '适用范围'].map((title, i) => ({
      title,
      finding: title + '的测量记录列出了相应条件。',
      interpretation: '条件差异会影响比较。',
      refs: [i ? 'A1' : 'S1'],
    })),
    timeline: [{ when: '五月', event: '发布记录', refs: ['S1'] }],
    limitations: ['样本范围有限。'],
    actions: ['按相同口径复测。'],
  };
  assert.deepEqual(checkReport(r, refs), []);
  assert.ok(checkReport({ ...r, findings: r.findings.slice(0, 1) }, refs).length);
  assert.ok(checkReport({ ...r, timeline: [{ when: '六月', event: '观察', refs: ['S99'] }] }, refs).length);
  const { artifact, markdown } = renderReport(r, refs, '2026-12-02');
  assert.deepEqual(diagnose(artifact), []);
  assert.ok(artifact.html.includes('&lt;img&gt;'));
  assert.ok(artifact.html.includes('id="ref-S1"'));
  assert.ok(markdown.includes('[S1](<https://example.org/record>)'));
  assert.deepEqual(
    diagnose({
      title: '静态介绍',
      summary: '简介',
      html: '<article lang="zh-CN" dir="ltr">内容</article>',
      css: '',
      js: '',
    }),
    [],
  );
});

test('Pi exposes effective tools and effort on the request where the delivery phase can constrain them', async (t) => {
  const { ProviderEvents } = await import('../server/provider-events.ts');
  const { providerModels } = await import('../server/config.ts');
  const db = new Store(':memory:');
  t.after(() => db.close());
  const owner = db.visitor(undefined).id,
    project = db.createProject(owner, 'wire').id;
  const id = db.admit(owner, project, {
    requestId: 'wire',
    baseId: null,
    choice: 'default',
    model: 'gpt-6.2-sol',
    prompt: 'hello',
  });
  new ProviderEvents(db);
  const model = providerModels.getModel('openai', 'gpt-6.2-sol')!;
  let names: string[] = [],
    inputTypes: string[] = [];
  let captured = false;
  await providerModels
    .streamSimple(
      model,
      {
        messages: [
          {
            role: 'system',
            content: 'Test only',
            timestamp: 1,
            toolsAdded: [
              {
                name: 'chooseDeliverable',
                description: 'Route',
                parameters: { type: 'object', properties: {} },
              },
            ],
          },
          { role: 'user', content: 'ATOMS_RUN ' + id + '\nhello', timestamp: 2 },
        ],
      },
      {
        apiKey: 'sk-local-offline-fixture',
        reasoning: 'high',
        onPayload: (payload) => {
          const body = payload as {
            tools?: { name: string }[];
            input: { type?: string }[];
            reasoning?: { effort: string };
          };
          names = body.tools?.map((t) => t.name) ?? [];
          inputTypes = body.input.map((i) => i.type ?? 'message');
          captured = body.reasoning?.effort === 'high';
          throw Error('fixture stops before any network I/O');
        },
        fetch: async () => {
          throw Error('unexpected network call');
        },
      },
    )
    .result();
  assert.ok(captured);
  assert.deepEqual(names, ['chooseDeliverable']);
  assert.ok(
    !inputTypes.some((v) => ['additional_tools', 'tool_search_output', 'configuration_update'].includes(v)),
  );
  const r = db.activeWork(id);
  // Pi can start a continuation after the eighth turn. Its transport must still require a reservation.
  for (let i = 0; i < 8; i++) {
    db.reserve(r, 20);
    db.settleAttempt(r, r.model, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, false);
  }
  let networkCalls = 0;
  const denied = await providerModels
    .streamSimple(
      model,
      { messages: [{ role: 'user', content: 'ATOMS_RUN ' + id + '\nhello', timestamp: 1 }] },
      {
        apiKey: 'local-fixture',
        fetch: async () => {
          networkCalls++;
          throw Error('unexpected transport');
        },
      },
    )
    .result();
  assert.equal(networkCalls, 0);
  assert.match(denied.errorMessage ?? '', /模型调用上限/);
});
