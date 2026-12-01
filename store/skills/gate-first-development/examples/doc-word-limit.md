# Example: Document Word Limit

## Requirement

Generate a Markdown project report under 2000 words. It must include sections named `Risks`, `Progress`, and `Next steps`.

## Gate contract excerpt

```yaml
hard_gates:
  - name: report-under-2000-words
    type: command
    command: "TODO: add/use project checker, e.g. scripts/check-word-count report.md --max 2000"
    rationale: "Enforces the explicit word limit."
    source_requirement: "report under 2000 words"
    required: true

  - name: report-required-sections
    type: command
    command: "TODO: add/use project checker, e.g. scripts/check-markdown-sections report.md Risks Progress 'Next steps'"
    rationale: "Enforces required document structure."
    source_requirement: "must include Risks, Progress, and Next steps"
    required: true

ungated_requirements: []
```

## Bad gates

```yaml
hard_gates:
  - name: report-exists
    command: "test -f report.md"
```

Why bad: file existence does not enforce word count or required sections.

## Better checker shape

A small checker can be language-agnostic:

```bash
check-word-count report.md --max 2000
check-markdown-sections report.md Risks Progress 'Next steps'
```

The exact command should come from the project. If no checker exists, create one as part of the task.
