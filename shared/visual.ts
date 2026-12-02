import type { VisualEdit } from './types.ts';
export const shadows = ['none', '0 2px 6px #0002', '0 6px 18px #0003', '0 14px 36px #0004'] as const;
const selector = /^#app(?: #[A-Za-z_][\w-]*)?(?: > [a-z][a-z0-9-]*:nth-of-type\([1-9]\d{0,3}\))*$/;
export function validSelector(s: unknown): s is string {
  return typeof s === 'string' && s.length > 4 && s.length <= 700 && selector.test(s);
}
export function validEdits(value: unknown): value is VisualEdit[] {
  if (!Array.isArray(value) || value.length > 120 || JSON.stringify(value).length > 30000) return false;
  const seen = new Set<string>();
  for (const p of value) {
    if (
      !p ||
      !validSelector(p.selector) ||
      seen.has(p.selector)
    )
      return false;
    seen.add(p.selector);
    if (p.styles !== undefined && (!p.styles || typeof p.styles !== 'object' || Array.isArray(p.styles)))
      return false;
    for (const [k, v] of Object.entries(p.styles || {})) {
      if (typeof v !== 'string') return false;
      if (k === 'border-radius' && /^(?:0|[1-9]\d{0,2})px$/.test(v)) continue;
      if (k === 'background-color' && (v === 'transparent' || /^#[a-f\d]{6}$/i.test(v))) continue;
      if (k === 'box-shadow' && shadows.some((s) => s === v)) continue;
      if ((k === 'display' && v === 'flex') || (k === 'flex-direction' && ['row', 'column'].includes(v)))
        continue;
      return false;
    }
    if (p.texts !== undefined && (!p.texts || typeof p.texts !== 'object' || Array.isArray(p.texts)))
      return false;
    if (
      Object.entries(p.texts || {}).some(
        ([k, v]) => !/^\d{1,4}$/.test(k) || typeof v !== 'string' || v.length > 4000,
      )
    )
      return false;
  }
  return true;
}
