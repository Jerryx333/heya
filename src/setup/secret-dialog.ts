import { macProgram } from '../platform/index.ts';
import { spawnSync } from 'node:child_process';

// A key the person types into a dialog on this Mac's screen: what a task's AI runs
// `heya account add … --key-dialog` with. The input is hidden; what is typed goes from
// osascript's stdout into the key file and nowhere else — not the terminal, the
// conversation or a log. The prompt goes in as an argument, never into the script text.
// Undefined when cancelled, timed out (5 minutes) or no one is at the screen.
const SCRIPT = `on run argv
  set answer to display dialog (item 1 of argv) with title "Heya" default answer "" with hidden answer buttons {"取消", "添加"} default button "添加" cancel button "取消" giving up after 300
  if gave up of answer then error number -128
  return text returned of answer
end run`;
export type DialogRun = (argv: string[]) => { status: number | null; stdout: string };
const osascript: DialogRun = argv => {
  const child = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 310_000 });
  return { status: child.status, stdout: child.stdout ?? '' };
};
export function askSecretOnScreen(prompt: string, run: DialogRun = osascript): string | undefined {
  const result = run([macProgram('/usr/bin/osascript'), '-e', SCRIPT, prompt]);
  const key = result.stdout.replace(/\r?\n$/, '');
  return result.status === 0 && key ? key : undefined;
}
