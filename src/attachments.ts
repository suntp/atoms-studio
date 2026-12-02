import type { Upload } from '../shared/workbench.ts';
import { unzipSync, strFromU8 } from 'fflate';

export const acceptFiles = '.txt,.md,.csv,.json,.pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.webp';
const textCap = 88000;
function bounded(text: string) {
  const data = new TextEncoder().encode(text);
  return data.length > textCap
    ? new TextDecoder().decode(data.slice(0, textCap)) + '\n[附件文本已截取]'
    : text;
}
function office(bytes: Uint8Array, ext: string) {
  let total = 0;
  const patterns: Record<string, RegExp> = {
    docx: /^word\/document\.xml$/,
    pptx: /^ppt\/slides\/slide\d+\.xml$/,
    xlsx: /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/,
  };
  const files = unzipSync(bytes, {
    filter: (f) => {
      if (!patterns[ext].test(f.name)) return false;
      total += f.originalSize;
      if (total > 12_000_000 || f.originalSize > 6_000_000) throw new Error('解压后的文档内容过大。');
      return true;
    },
  });
  const parser = new DOMParser(),
    xml = (key: string) => {
      const doc = parser.parseFromString(strFromU8(files[key]), 'application/xml');
      if (doc.querySelector('parsererror') || doc.doctype) throw new Error('文档 XML 无效。');
      return doc;
    };
  const elements = (e: Document | Element, tag: string) => Array.from(e.getElementsByTagNameNS('*', tag));
  const names = Object.keys(files).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!names.length) throw new Error('文件中没有可识别的 Office 正文。');
  if (ext === 'xlsx') {
    const strings = files['xl/sharedStrings.xml']
      ? elements(xml('xl/sharedStrings.xml'), 'si').map((n) => n.textContent ?? '')
      : [];
    return names
      .filter((k) => k.includes('worksheets'))
      .map(
        (k, i) =>
          '工作表 ' +
          (i + 1) +
          '\n' +
          elements(xml(k), 'row')
            .map((row) =>
              elements(row, 'c')
                .map((c) => {
                  const v = elements(c, 'v')[0]?.textContent ?? '';
                  return (
                    (c.getAttribute('r') ?? '') +
                    '=' +
                    (c.getAttribute('t') === 's'
                      ? (strings[Number(v)] ?? '')
                      : c.getAttribute('t') === 'inlineStr'
                        ? (elements(c, 'is')[0]?.textContent ?? '')
                        : v)
                  );
                })
                .join('\t'),
            )
            .join('\n'),
      )
      .join('\n\n');
  }
  return names
    .map(
      (k, i) =>
        (ext === 'pptx' ? '幻灯片 ' + (i + 1) + '\n' : '') +
        elements(xml(k), 'p')
          .map((p) =>
            elements(p, 't')
              .map((t) => t.textContent)
              .join(''),
          )
          .join('\n'),
    )
    .join('\n\n');
}
async function imageUpload(file: File): Promise<Upload> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1250 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return {
      name: file.name,
      text: '',
      image: { mime: 'image/jpeg', data: canvas.toDataURL('image/jpeg', 0.78).split(',')[1] },
    };
  } finally {
    bitmap.close();
  }
}
export async function parseAttachment(file: File): Promise<Upload[]> {
  if (!file.size || file.size > 10_000_000) throw new Error('请选择 10 MB 以内的非空文件。');
  const ext = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  if (
    /^image\/(?:png|jpeg|webp|gif|avif|bmp)$/.test(file.type) ||
    ['png', 'jpg', 'jpeg', 'webp'].includes(ext)
  )
    return [await imageUpload(file)];
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (['docx', 'pptx', 'xlsx'].includes(ext))
    return [{ name: file.name, text: bounded(office(bytes, ext)) }];
  if (ext === 'pdf') {
    const pdf = await import('pdfjs-dist');
    pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
    const task = pdf.getDocument({ data: bytes, useSystemFonts: true });
    const doc = await task.promise;
    try {
      const pages: string[] = [],
        images: Upload[] = [];
      let chars = 0;
      for (let i = 1; i <= Math.min(doc.numPages, 40) && chars < textCap; i++) {
        const page = await doc.getPage(i),
          content = await page.getTextContent();
        const text = content.items.map((v) => ('str' in v ? v.str : '')).join(' ');
        pages.push('第 ' + i + ' 页\n' + text);
        chars += text.length;
        if (!text.trim() && images.length < 2) {
          const v = page.getViewport({ scale: 1 });
          const vp = page.getViewport({ scale: Math.min(1.5, 1100 / Math.max(v.width, v.height)) }),
            canvas = document.createElement('canvas');
          canvas.width = Math.ceil(vp.width);
          canvas.height = Math.ceil(vp.height);
          await page.render({ canvas, viewport: vp }).promise;
          images.push({
            name: file.name + '-' + i + '.jpg',
            text: '',
            image: { mime: 'image/jpeg', data: canvas.toDataURL('image/jpeg', 0.72).split(',')[1] },
          });
        }
        page.cleanup();
      }
      return [
        {
          name: file.name,
          text: bounded(
            pages.join('\n\n') + (doc.numPages > pages.length ? '\n[节选前 ' + pages.length + ' 页]' : ''),
          ),
        },
        ...images,
      ];
    } finally {
      await task.destroy();
    }
  }
  if (['txt', 'md', 'csv', 'json'].includes(ext))
    return [{ name: file.name, text: bounded(new TextDecoder().decode(bytes)) }];
  throw new Error('支持 PDF、图片、DOCX、XLSX、PPTX 和文本文件。');
}
