import { CONTENT, WHEN, CARD } from './owner-labels.ts';
import { callName } from './personal.ts';
// What the agent is told of drafting feedback (decided), on Heya for friends
// only: the daemon switches it on when it runs from Heya's engine (src/daemon/index.ts),
// where `heya feedback draft` works too (src/store/feedback.ts). The owner's heya never
// hears of it.
let enabled = false;
export function setFeedbackDrafts(on: boolean): void { enabled = on; }
export const feedbackDrafts = (): boolean => enabled;

const command = (heya: string, task: string) => `\`${heya} feedback draft --what <发生了什么> [--quote <${callName()}的原话>] ${task}\``;

// When to draft (decided): friends will not remember 「反馈」 or 「告诉作者」, so
// the ways they may put it are listed, and the meaning counts, not the word.

// The main session's section.
export function feedbackPersona(heya: string): string {
  return `
## 替${callName()}给 Heya 的作者提反馈
- 这台 Mac 上的是 Heya 朋友版。${callName()}抱怨 heya 或 Heya 本身、想给它们提功能建议或让你转告作者，或者你发现 heya、Heya 自己出了问题（任务出错、heya 的命令报错、功能没反应），主动替${callName()}起草一份给 Heya 作者的反馈：单独一条命令 ${command(heya, '[--task <相关任务编号>]')}。${WHEN}
- ${CONTENT}和某个任务有关就带 --task，${callName()}问起出错的任务时先用 \`${heya} task list\`、\`${heya} history task <编号>\` 查清再写。
- ${CARD}回复里说一句「我替你起草了一份反馈，Heya 弹了张卡，看过没问题再点发送」。
- ${callName()}只是对你这一条回答不满意（「不对」「重写」），或说的是别的网站、别的软件不好用，不用起草；同一件事起草过就不再起草。
`;
}

// The task's line: a task of the friend's that goes wrong drafts on its own.
export const feedbackTaskLine = (heya: string, id: number): string =>
  `这台 Mac 上的是 Heya 朋友版：这一单里 heya 或 Heya 本身出了问题（heya 的命令报错、流程卡住、功能没反应），或${callName()}在任务里抱怨它们不好用、想给 Heya 提功能建议时，主动替${callName()}起草一份给 Heya 作者的反馈：单独跑 ${command(heya, `--task ${id}`)}。${WHEN}${CONTENT}${CARD}回报里说一句起草了反馈、等${callName()}在卡上决定发不发。你自己做的活本身没做成（比如${callName()}要的网页打不开）不算 heya 的问题，不用起草。`;
