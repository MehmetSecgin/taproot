import { spawn } from 'node:child_process';
import { firstNonEmpty } from '../../core/text-presence.js';
import { collectText } from './stream-text.js';
import { truncateDetail } from './truncate-detail.js';

export type ShellCommandOutcome = {
  ok: boolean;
  detail: string;
};

export async function runShellCommand(command: string, timeoutMs: number): Promise<ShellCommandOutcome> {
  return new Promise((resolve) => {
    const proc = spawn('/bin/sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = collectText(proc.stdout);
    const stderr = collectText(proc.stderr);
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      resolve({ ok: false, detail: `command timed out after ${timeoutMs}ms` });
    }, timeoutMs);

    const finish = (outcome: ShellCommandOutcome): void => {
      clearTimeout(timer);
      resolve(outcome);
    };

    proc.once('error', (error) => {
      finish({ ok: false, detail: truncateDetail(error.message === '' ? 'spawn error' : error.message) });
    });
    proc.once('exit', (code) => {
      const output = stdout().trim();
      if (code === 0) {
        finish({ ok: true, detail: output === '' ? 'ok' : output });
        return;
      }
      const failureOutput = firstNonEmpty(stderr().trim(), output) ?? `exit=${code}`;
      finish({ ok: false, detail: truncateDetail(failureOutput) });
    });
  });
}
