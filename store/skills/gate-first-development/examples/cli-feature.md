# Example: CLI Feature

## Requirement

Add a `users export` CLI command. It must appear in help output, reject missing `--format`, and export JSON with fields `id`, `email`, and `created_at`.

## Gate contract excerpt

```yaml
hard_gates:
  - name: cli-help-lists-users-export
    type: command
    command: "<project-cli> --help | grep 'users export'"
    rationale: "Users can discover the new command."
    source_requirement: "Add a users export CLI command."
    required: true

  - name: cli-rejects-missing-format
    type: command
    command: "<project-cli> users export 2>&1 | grep -E 'format|required'"
    rationale: "Invalid invocation fails with a useful error."
    source_requirement: "reject missing --format"
    required: true

  - name: cli-json-schema
    type: schema
    command: "<project-specific test command for JSON export schema>"
    rationale: "Exported JSON contains required fields with stable names."
    source_requirement: "export JSON with id, email, created_at"
    required: true

soft_gates:
  - name: cli-error-copy-quality
    type: rubric
    rubric: "Error text should tell the user exactly how to fix the missing format."
    rationale: "Improves CLI UX but is not the core functional check."
```

## Review notes

- A unit test alone may be sufficient if it runs the real command parser.
- A snapshot of help output is useful only if it fails when the new command is missing.
- Schema checks should assert field names, not merely valid JSON.
