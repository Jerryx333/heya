// What a task hands to the main session (老板 「类似的需要去主会话操作的，
// 都改为按钮，直接发送过去」「然后在主会话就不需要我再点击确认了，因为我都会确认」): a report
// line 「交给 heya：」 and right under it a code block holding one command only the main
// session may run. Heya puts a button under that report; the owner's click sends the
// command to the main session and stands for the approval its guard would ask for.

export const HANDOFF_LIMIT = 4000;
const HEAD = /^[ \t>]*(?:\*\*)?交给 ?heya[：:](?:\*\*)?[ \t]*$/i;

// The command in the first 「交给 heya：」 block of a report, trimmed; none when the line
// has no code block right under it, or the block is empty or too long.
export function handoffCommand(text: string): string | undefined {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!HEAD.test(lines[i]!)) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j]!.trim()) j++;
    const fence = /^[ \t]*(`{3,}|~{3,})[^`~]*$/.exec(lines[j] ?? '');
    if (!fence) return;
    const end = lines.findIndex((line, k) => k > j && line.trim().startsWith(fence[1]!) && !line.trim().slice(fence[1]!.length).trim());
    if (end < 0) return;
    const command = lines.slice(j + 1, end).join('\n').trim();
    return command && Array.from(command).length <= HANDOFF_LIMIT && !command.includes('\0') ? command : undefined;
  }
}

// What the main session gets when the owner clicks, in the owner's words (heya neutralizes
// headers in them): the command as the task wrote it.
export const handoffMessage = (task: number, command: string): string =>
  `我在 Heya 点了任务 #${task} 回报下的「交给 heya」：点这个按钮就是我的确认。下面这条命令照原样单独跑一次，不用再问我，跑完一两句说结果。\n\n\`\`\`\n${command}\n\`\`\``;
