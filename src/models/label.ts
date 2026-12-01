// A model's name as Heya shows it, the same on Settings → AI → Agent and in the model pickers.
// A config that names the model (「Opus 5.5」「DeepSeek V4.1 Flash」) keeps its name; one whose label is only the
// id (「gpt-6-astra」, as `heya ai` writes it for a Codex account) is said as people say it (「GPT-6-Astra」), by the
// same rule as the Mac app's modelName (apps/desktop/ui_model_names.go), so two computers that wrote the label
// differently show one name.
const claude = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+)(?:-(\d{1,2}))?)?(?:-\d{8})?$/;

export function tidyModelId(id: string): string | null {
  const lower = id.trim().toLowerCase(), m = claude.exec(lower);
  if (m) return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)}${m[2] ? ` ${m[2]}${m[3] ? `.${m[3]}` : ''}` : ''}`;
  const rest = lower.startsWith('gpt-') ? lower.slice(4) : '';
  if (rest) return `GPT-${rest.split('-').map(p => /^[a-z]/.test(p) ? p[0]!.toUpperCase() + p.slice(1) : p).join('-')}`;
  return null;
}

export function modelLabel(model: { id: string; label?: string }): string {
  const label = model.label?.trim() ?? '';
  if (label && label.toLowerCase() !== model.id.trim().toLowerCase()) return label;
  return tidyModelId(model.id) ?? (label || model.id);
}
