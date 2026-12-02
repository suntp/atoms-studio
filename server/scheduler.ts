import { config, PublicError, resolveModel } from './config.ts';
import type { Store } from './store.ts';
export function startScheduler(store: Store, wake: () => void) {
  const tick = (now = Date.now()) => {
    for (const schedule of store.workspace.due(now)) {
      try {
        store.transaction(() => {
          if (!store.workspace.isDue(schedule)) return;
          const key = 'schedule:' + schedule.id + ':' + schedule.nextAt;
          const p =
              schedule.target === 'new'
                ? store.createProject(schedule.owner, schedule.prompt.slice(0, 60), key)
                : store.project(schedule.owner, schedule.projectId),
            prefs = store.workspace.preferences(schedule.owner);
          const model = resolveModel(schedule.model, prefs.defaultModel);
          const run = store.admit(schedule.owner, p.id, {
            requestId: key,
            enqueue: true,
            baseId: p.currentId,
            choice: schedule.model,
            model,
            prompt: schedule.prompt,
            timeZone: schedule.zone,
          });
          store.workspace.advanced(schedule, now, run, null);
        });
        wake();
      } catch (e) {
        if (e instanceof PublicError && e.status === 409) continue;
        if (e instanceof PublicError) store.workspace.advanced(schedule, now, null, e.message);
        else console.error('Scheduled admission failed');
      }
    }
  };
  const timer = setInterval(tick, 10000);
  timer.unref();
  tick();
  return { tick, close: () => clearInterval(timer) };
}
