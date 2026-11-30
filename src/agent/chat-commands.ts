// The owner's slash commands in a chat with heya (router.ts), and what heya says on its own rotations.
import { say } from '../l10n/index.ts';

export const COMMAND = /^\/(?:(new|status|tasks)|(stop)(?:\s+#?([1-9]\d{0,8}))?|(model|effort|seat)(?:\s+(\S+))?)\s*$/i;
// Only the owner's /new is answered. A rotation heya makes on its own says
// nothing: the owner has one chat with heya (docs/design.md「对老板的概念」), and
// a notice each time the context filled was most of the chat.
export const ROTATED: Record<string, string> = {
  get new() { return say().noticeNewWithHandoff; },
};
