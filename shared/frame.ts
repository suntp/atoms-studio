import type { Artifact } from './types.ts';
export function frameDocument(artifact: Artifact, runtime: string, frameEditor: string, visualLayer: string) {
  const nonce = crypto.randomUUID().replaceAll('-', '');
  const data = JSON.stringify({
    html: artifact.html,
    css: artifact.css,
    js: artifact.js,
    edits: artifact.source?.edits ?? [],
  })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:where(:root){color-scheme:light;color:CanvasText}*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif}button,input,select,textarea{font:inherit}button{cursor:pointer}</style></head><body><div id="app"></div><script type="application/json" id="atoms-artifact">${data}</script><script nonce="${nonce}">const installVisualLayer = ${visualLayer};
const installFrameEditor = ${frameEditor};
${runtime}</script></body></html>`;
}
