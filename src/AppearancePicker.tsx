import { useSyncExternalStore } from 'react';
import { Moon, Sun, Monitor } from 'lucide-react';
type Mode = 'system' | 'light' | 'dark';
declare global {
  interface Window {
    atomsAppearance: {
      get: () => Mode;
      set: (mode: Mode) => void;
      subscribe: (cb: () => void) => () => void;
    };
  }
}
const observeAppearance = (callback: () => void) => window.atomsAppearance.subscribe(callback);
const resolvedAppearance = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
export function useResolvedAppearance() {
  return useSyncExternalStore(observeAppearance, resolvedAppearance, () => 'light');
}
export function AppearancePicker() {
  const pref = window.atomsAppearance,
    mode = useSyncExternalStore(pref.subscribe, pref.get);
  const Icon = mode === 'system' ? Monitor : mode === 'dark' ? Moon : Sun;
  return (
    <label className="appearance-picker" title="界面外观">
      <Icon size={15} aria-hidden="true" />
      <select aria-label="界面外观" value={mode} onChange={(e) => pref.set(e.target.value as Mode)}>
        <option value="system">跟随系统</option>
        <option value="light">浅色</option>
        <option value="dark">深色</option>
      </select>
    </label>
  );
}
