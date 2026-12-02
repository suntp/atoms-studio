import { useEffect, useState } from 'react';
import { Clock3 } from 'lucide-react';
import type { Run } from '../shared/types.ts';
function duration(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return sec < 60 ? sec + ' 秒' : Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
}
const clock = (ms: number) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
export function RunTiming({ run }: { run: Run }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (run.finishedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [run.finishedAt]);
  const start = run.startedAt ?? run.createdAt,
    end = run.finishedAt ?? now;
  return (
    <div className="run-timing">
      <Clock3 size={12} />
      {run.waiting || (!run.startedAt && !run.finishedAt) ? (
        '排队 ' + duration(now - run.createdAt)
      ) : (
        <>
          {run.startedAt && run.startedAt - run.createdAt >= 1000 && (
            <span>排队 {duration(run.startedAt - run.createdAt)}</span>
          )}
          <span>
            {run.finishedAt ? '耗时 ' : '已用时 '}
            {duration(end - start)}
          </span>
          {run.firstResponseAt && (
            <time dateTime={new Date(run.firstResponseAt).toISOString()}>
              首响 {clock(run.firstResponseAt)}（{duration(run.firstResponseAt - start)}）
            </time>
          )}
          {run.finishedAt && (
            <time dateTime={new Date(end).toISOString()} title={new Date(end).toLocaleString()}>
              完成于 {clock(end)}
            </time>
          )}
        </>
      )}
    </div>
  );
}
