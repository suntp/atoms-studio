import { spawnSync } from 'node:child_process';
import { parse } from 'shell-quote';
import type { WorkspaceData } from './workspace-data.ts';
import { filePath } from './workspace-data.ts';
import { PublicError } from './config.ts';

const invalid = (message: string): never => {
  throw new PublicError(400, message);
};
const help = 'pwd, ls, cat, echo, head, tail, wc, sort, uniq, grep。支持文本管道和 > 文件写入。';
export function runTerminal(fs: WorkspaceData, project: string, line: string, allowWrite = true) {
  if (typeof line !== 'string' || line.length > 1500 || !line.trim())
    return invalid('请输入一条项目终端命令。');
  const args = parse(line, () => ''),
    stages: string[][] = [[]];
  let target: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg === 'string') stages.at(-1)!.push(arg);
    else if ('op' in arg && arg.op === '|' && stages.at(-1)!.length && stages.length < 4)
      stages.push([]);
    else if (
      'op' in arg &&
      arg.op === '>' &&
      i === args.length - 2 &&
      typeof args[i + 1] === 'string' &&
      allowWrite
    ) {
      target = filePath(args[i + 1]);
      break;
    } else return invalid('这项命令操作不在项目终端支持范围内。');
  }
  let output = '';
  for (const [index, stage] of stages.entries()) {
    const [cmd, ...a] = stage;
    if (cmd === 'help') {
      output = help;
      continue;
    }
    if (cmd === 'pwd' && !a.length) {
      output = '/workspace\n';
      continue;
    }
    if (cmd === 'ls' && (a.length === 0 || (a.length === 1 && ['.', '/workspace'].includes(a[0])))) {
      output =
        fs
          .files(project)
          .map((f) => f.path)
          .join('\n') + '\n';
      continue;
    }
    if (cmd === 'echo') {
      output = a.join(' ') + '\n';
      continue;
    }
    if (cmd === 'cat' && a.length) {
      output = a.map((name) => fs.read(project, name)).join('');
    } else if (cmd === 'cat' && index > 0 && !a.length) {
      continue;
    } else {
      if (!['wc', 'head', 'tail', 'sort', 'uniq', 'grep'].includes(cmd))
        return invalid('支持的命令为 ' + help);
      const flags: string[] = [];
      let pos = 0;
      if (cmd === 'grep') {
        if (a[pos] === '-F') pos++;
        if (!a[pos]) return invalid('grep 需要搜索文本。');
        flags.push('-F', '--', a[pos++]);
      } else if ((cmd === 'head' || cmd === 'tail') && a[pos] === '-n') {
        if (!/^\d{1,3}$/.test(a[pos + 1] ?? '')) return invalid('行数须在 0–999 之间。');
        flags.push('-n', a[pos + 1]);
        pos += 2;
      } else if (a[pos]?.startsWith('-')) {
        const flag = a[pos++],
          allowed =
            cmd === 'wc' ? /^-[clmw]+$/ : cmd === 'sort' ? /^-[nru]+$/ : cmd === 'uniq' ? /^-c$/ : /^$/;
        if (!allowed.test(flag)) return invalid('该命令选项不受支持。');
        flags.push(flag);
      }
      if (a.length - pos > 1) return invalid('每次最多读取一个输入文件。');
      if (a[pos]) output = fs.read(project, a[pos]);
      const result = spawnSync(cmd, flags, {
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
        input: output,
        encoding: 'utf8',
        timeout: 1000,
        maxBuffer: 192000,
      });
      if (result.error || (result.status !== 0 && !(cmd === 'grep' && result.status === 1)))
        return invalid('文本命令未能完成。');
      output = result.stdout;
    }
    if (Buffer.byteLength(output) > 160_000) return invalid('命令输出过大。');
  }
  if (target) fs.write(project, target, output);
  return {
    cwd: '/workspace',
    output: target ? '已写入 ' + target : output.slice(0, 24000),
    truncated: !target && output.length > 24000,
  };
}
