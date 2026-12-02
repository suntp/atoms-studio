import { Check, MousePointer2, Type, X } from 'lucide-react';
import { shadows } from '../shared/visual.ts';
export type EditMode = 'off' | 'style' | 'text';
export type Selection = { selector: string; tag: string; radius: string; background: string };
export function PreviewEditor({
  mode,
  setMode,
  selected,
  dirty,
  saving,
  save,
  discard,
  style,
}: {
  mode: EditMode;
  setMode: (m: EditMode) => void;
  selected: Selection[];
  dirty: boolean;
  saving: boolean;
  save: () => void;
  discard: () => void;
  style: (s: Record<string, string>) => void;
}) {
  const last = selected.at(-1);
  const rgb = last?.background
    ?.match(/\d+/g)
    ?.slice(0, 3)
    .map((v) => Number(v).toString(16).padStart(2, '0'))
    .join('');
  return (
    <div className="visual-tools">
      <div className="visual-actions">
        <button aria-pressed={mode === 'style'} onClick={() => setMode(mode === 'style' ? 'off' : 'style')}>
          <MousePointer2 size={15} />
          选元素
        </button>
        <button aria-pressed={mode === 'text'} onClick={() => setMode(mode === 'text' ? 'off' : 'text')}>
          <Type size={15} />
          改文字
        </button>
        {(mode !== 'off' || dirty) && (
          <>
            <button aria-label="退出编辑并撤销未保存修改" disabled={saving} onClick={discard}>
              <X size={14} />
              退出
            </button>
            <button className="save-visual" onClick={save} disabled={!dirty || saving}>
              <Check size={14} />
              {saving ? '保存中' : '保存版本'}
            </button>
          </>
        )}
      </div>
      {mode === 'text' && <small>点击要修改的文字，Enter 完成，Shift + Enter 换行。</small>}
      {mode === 'style' &&
        (selected.length ? (
          <div className="element-inspector" key={selected.map((x) => x.selector).join('|')}>
            <b>
              {selected.length === 1 ? '‹' + selected[0].tag + '›' : '选中 ' + selected.length + ' 个元素'}
            </b>
            <label>
              圆角
              <input
                type="number"
                aria-label="圆角像素"
                min={0}
                max={999}
                defaultValue={parseInt(last?.radius ?? '0') || 0}
                onChange={(e) => {
                  if (/^\d{1,3}$/.test(e.target.value))
                    style({ 'border-radius': Number(e.target.value) + 'px' });
                }}
              />
            </label>
            <label>
              背景
              <input
                type="color"
                aria-label="背景颜色"
                defaultValue={rgb?.length === 6 ? '#' + rgb : '#ffffff'}
                onChange={(e) => style({ 'background-color': e.target.value })}
              />
            </label>
            <button onClick={() => style({ 'background-color': 'transparent' })}>透明</button>
            <label>
              排列
              <select
                aria-label="排列方向"
                defaultValue=""
                onChange={(e) => style({ display: 'flex', 'flex-direction': e.target.value })}
              >
                <option value="" disabled>
                  选择
                </option>
                <option value="row">横向</option>
                <option value="column">纵向</option>
              </select>
            </label>
            <label>
              阴影
              <select
                aria-label="阴影"
                defaultValue=""
                onChange={(e) => style({ 'box-shadow': e.target.value })}
              >
                <option value="" disabled>
                  选择
                </option>
                {shadows.map((v, i) => (
                  <option key={v} value={v}>
                    {['无', '浅', '中', '深'][i]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <small>点击预览元素，按住 Ctrl 或 ⌘ 点击可多选。</small>
        ))}
    </div>
  );
}
