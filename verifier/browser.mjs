// The web service sends isolated preview srcdocs over a private Unix socket.
import { createServer } from 'node:http';
import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import { chromium } from 'playwright-core';
const socket = process.env.VERIFIER_SOCKET;
if (!socket) throw new Error('Set a private VERIFIER_SOCKET path');
try {
  if (!lstatSync(socket).isSocket()) throw new Error('Verifier path is occupied');
  unlinkSync(socket);
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
const executablePath = process.env.CHROMIUM_PATH;
const maxBytes = 1_150_000;

async function trial(browser, doc, input, mountOnly = false) {
  const context = await browser.newContext({
    viewport: { width: input.width, height: input.height },
    serviceWorkers: 'block',
    offline: true,
    hasTouch: true,
    isMobile: true,
    acceptDownloads: false,
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(3500);
    // A named top-level origin lets Chromium isolate the sandboxed srcdoc in its own site instance.
    // This document is fulfilled in memory. Every other navigation and resource request is blocked.
    const origin = 'https://atoms-preview.invalid/';
    const wrapper =
      '<meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}iframe{display:block;border:0;width:100vw;height:100vh}</style>';
    await context.route('**/*', (route) => {
      const r = route.request();
      return r.url() === origin && r.isNavigationRequest() && r.frame() === page.mainFrame()
        ? route.fulfill({ status: 200, contentType: 'text/html;charset=utf-8', body: wrapper })
        : route.abort();
    });
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 3500 });
    await page.evaluate(
      ({ doc, initial }) => {
        const frame = document.createElement('iframe'),
          channel = new MessageChannel();
        frame.sandbox = 'allow-scripts allow-forms';
        let state = { value: initial, rev: 0 };
        window.trial = { ready: false, errors: 0, error: '' };
        channel.port1.onmessage = ({ data: m }) => {
          if (m.type === 'booted') window.trial.ready = true;
          if (m.type === 'runtime-error') {
            window.trial.errors++;
            window.trial.error = String(m.message || '').slice(0, 160);
          }
          if (m.type !== 'request') return;
          let error;
          if (m.op === 'save') {
            if (m.expectedRev !== state.rev || JSON.stringify(m.value ?? null).length > 48000)
              error = 'Invalid state update';
            else state = { value: m.value, rev: state.rev + 1 };
          } else if (m.op !== 'load') error = 'Unsupported state operation';
          channel.port1.postMessage({ type: 'reply', id: m.id, result: state, error });
        };
        frame.onload = () => frame.contentWindow.postMessage({ type: 'atoms-connect' }, '*', [channel.port2]);
        frame.srcdoc = doc;
        document.body.append(frame);
      },
      { doc, initial: input.state },
    );
    await page.waitForFunction(() => window.trial.ready);
    const frame = page.frames().find((f) => f.parentFrame() === page.mainFrame());
    if (!frame) throw new Error('Preview did not boot');
    const target = frame.locator(input.selector);
    const settle = () =>
      frame.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
    if (mountOnly) {
      let mounted = false;
      try {
        await frame.waitForFunction((selector) => {
          const root = document.querySelector(selector);
          return !!(root?.firstElementChild || root?.textContent?.trim());
        }, input.selector);
        await settle();
        mounted = true;
      } catch {
        // The candidate never rendered, or the isolated frame became unavailable.
      }
      const { errors, error } = await page.evaluate(() => window.trial);
      return { mounted: mounted && !errors, error };
    }
    await settle();
    if ((await target.count()) === 1) await target.scrollIntoViewIfNeeded({ timeout: 1300 }).catch(() => {});
    const read = () =>
      frame.evaluate((selector) => {
        const items = document.querySelectorAll(selector),
          el = items.length === 1 ? items[0] : null;
        const r = el?.getBoundingClientRect(),
          style = el ? getComputedStyle(el) : null;
        const round = (v) => Math.round(v ?? 0);
        const roundRect = {
          x: round(r?.x),
          y: round(r?.y),
          width: round(r?.width),
          height: round(r?.height),
        };
        const visible =
          !!r &&
          r.width > 0 &&
          r.height > 0 &&
          r.bottom > 0 &&
          r.right > 0 &&
          r.top < innerHeight &&
          r.left < innerWidth &&
          style?.visibility !== 'hidden' &&
          Number(style?.opacity) > 0;
        const styles = Object.fromEntries(
          [
            'color',
            'backgroundColor',
            'fontSize',
            'fontWeight',
            'borderRadius',
            'display',
            'padding',
            'gap',
            'flexDirection',
            'textAlign',
            'boxShadow',
          ].map((k) => [k, style?.[k] || '']),
        );
        return {
          found: !!el,
          tag: el?.localName || '',
          text: (el?.innerText || el?.getAttribute('aria-label') || '').trim().slice(0, 400),
          visible,
          ...roundRect,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          styles,
          pageText: (document.getElementById('app')?.innerText || '').slice(0, 2800),
        };
      }, input.selector);
    const before = await read();
    let clicked = false;
    if (input.action === 'click' && before.found) {
      try {
        await target.tap({ timeout: 2000 });
        clicked = true;
      } catch {
        /* Obstructed or disabled target. */
      }
      await settle();
    }
    return { before, after: await read(), clicked, errors: await page.evaluate(() => window.trial.errors) };
  } finally {
    await context.close();
  }
}
async function runBrowser(input, mountOnly) {
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    chromiumSandbox: process.env.ATOMS_ISOLATED_BROWSER !== '1',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.TMPDIR || '/tmp',
      TMPDIR: process.env.TMPDIR || '/tmp',
      LANG: 'en_US.UTF-8',
    },
    args: [
      '--disable-background-networking',
      '--no-first-run',
      '--disable-extensions',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
    timeout: 10000,
  });
  const timer = setTimeout(() => void browser.close().catch(() => {}), 16500);
  try {
    if (mountOnly) return await trial(browser, input.candidate, input, true);
    return {
      original: await trial(browser, input.original, input),
      candidate: await trial(browser, input.candidate, input),
    };
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}
let running = 0;
const server = createServer(async (req, res) => {
  try {
    const mountOnly = req.url === '/mount';
    if (req.method !== 'POST' || (!mountOnly && req.url !== '/replay')) {
      res.writeHead(404).end();
      return;
    }
    if (running >= 2) {
      res.writeHead(503).end();
      return;
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString());
    if (
      !['candidate', 'selector'].every((k) => typeof input[k] === 'string') ||
      !['width', 'height'].every((k) => Number.isInteger(input[k]) && input[k] >= 1 && input[k] <= 4096) ||
      (!mountOnly && (typeof input.original !== 'string' || !['click', 'inspect'].includes(input.action)))
    ) {
      res.writeHead(400).end();
      return;
    }
    if (running >= 2) {
      res.writeHead(503).end();
      return;
    }
    running++;
    try {
      const result = await runBrowser(input, mountOnly);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    } finally {
      running--;
    }
  } catch {
    res.writeHead(422).end('Preview replay unavailable');
  }
});
server.requestTimeout = 30000;
server.listen(socket, () => chmodSync(socket, 0o660));
