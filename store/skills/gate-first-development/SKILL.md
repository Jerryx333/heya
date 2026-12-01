---
name: gate-first-development
description: "Cross-project docs-first/gate-first development: write or update a small spec/PRD, turn requirements into executable gates before implementation, review gate coverage, and drive agent loops with gate evidence. Use when planning coding tasks, writing specs/issues, reviewing task readiness, or guiding agents to implement against checkable acceptance criteria."
---

# Gate-first Development

Gate-first development turns natural-language requirements into checkable gates before implementation. The goal is to prevent agents from implementing first, then writing tests that merely match the implementation.

Use this skill when you need to:

- turn a vague feature/bugfix/spec into an execution contract;
- write or update a PRD/spec before coding;
- extract hard checks from requirements;
- review whether gates actually cover the requirements;
- guide a coder agent after gate failures;
- distinguish deterministic checks from human/rubric review.

Use the target project’s documented tools and commands, for example those in its contributor guide, CI configuration or task runner.

## Core rule

Before implementation, produce or update a small spec/PRD and then a gate contract:

```text
document/spec → requirements → gates + ungated requirements → implementation → gate evidence → done
```

The spec/PRD does not need to be heavyweight. It must be enough to state the user-visible behavior, boundaries, non-goals, failure modes, and acceptance criteria before code changes begin. For trivial typo/docs-only tasks, this can be a short inline contract; for behavior changes, write/update the project’s normal spec/issue/plan artifact.

Do not use this flow:

```text
requirements → implementation → tests written to match implementation → done
```

A task is not done because the agent says it is done. It is done when required gates pass, human gates are resolved, and remaining ungated requirements are explicitly reported.

## Mental model

- **Spec/PRD = requirements source.** It states behavior, scope, boundaries, non-goals, and failure modes before implementation starts.
- **Skill = coach.** It teaches the agent how to create and use gates.
- **Contract = source of truth.** It stores this task's gates.
- **Runtime/CI/checker = referee.** It executes gates and records pass/fail evidence.
- **Agent = player.** It implements against the frozen contract and responds to gate failures.

A skill can generate and review gates, but it cannot be the sole source of enforcement. Required gates should be executed by the runtime, CI, or explicit commands whenever possible.

## When invoked

1. Read the user's requirement or the linked spec/issue.
2. If there is no current spec/issue/plan artifact and the task changes behavior, create or update one before writing code. Keep it concise but explicit about:
   - user-visible behavior;
   - in-scope and out-of-scope work;
   - invariants and “must not” constraints;
   - failure/edge cases;
   - acceptance criteria that can become gates.
3. Read project context only as needed:
   - `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `.windsurfrules`;
   - package scripts (`package.json`, `pyproject.toml`, `Makefile`, `Justfile`, CI files);
   - existing test/check scripts.
4. Extract gate candidates from the requirement/spec.
5. Produce or update a gate contract.
6. If reviewing, score coverage and identify missing gates.
7. If implementing, keep gates frozen unless the user explicitly changes the contract.

## Gate taxonomy

### Hard gates

Hard gates must pass before the task can be marked complete.

Examples:

- typecheck passes;
- unit/integration tests pass;
- generated document is under a word limit;
- JSON output matches a schema;
- a migration is idempotent;
- no file exceeds a configured size budget;
- CLI help includes a new command.

### Soft gates

Soft gates warn but do not block completion. They must be visible in the final report.

Examples:

- copy is slightly over a preferred length;
- Lighthouse score is below target but above minimum;
- reviewer suggests minor wording polish;
- non-critical visual alignment issue.

### Human gates

Human gates require user approval.

Examples:

- deploy to production;
- delete or migrate live data;
- merge PR;
- approve visual direction;
- accept legal/compliance wording.

### Rubric gates

Rubric gates use an independent reviewer/LLM/human rubric for judgment. They are useful but less deterministic than command gates.

Examples:

- report is clear enough for an executive;
- UI feels on-brand;
- implementation did not exceed scope;
- solution is maintainable.

Do not pretend subjective requirements are deterministic. Mark them as rubric or human gates and state the remaining uncertainty.

## Requirement extraction cues

Treat these words as gate candidates:

- must, required, mandatory;
- cannot, must not, never, do not;
- less than, greater than, at least, at most, no more than;
- includes, contains, excludes;
- only, exactly, preserve, keep, compatible;
- backwards compatible, no regression, unchanged;
- timeout, latency, performance budget;
- schema, format, fields, columns;
- mobile, desktop, Safari, viewport;
- idempotent, retry-safe, concurrency-safe.

For every such cue, ask: can this become a command, assertion, schema, golden diff, static check, browser check, or reviewer rubric?

## Output protocol

When planning or writing a spec, output this structure.

```yaml
gate_contract:
  task_title: "<short title>"
  spec_source:
    path: "<project spec/issue/plan path, or inline>"
    status: "created | updated | existing | inline-trivial"
    summary: "<short requirement summary>"
  scope:
    included:
      - "<what is in scope>"
    excluded:
      - "<what is explicitly out of scope>"
  hard_gates:
    - name: "<kebab-case-name>"
      type: "command | schema | file_assertion | golden_diff | browser_check"
      command: "<project-specific command, or TODO: resolve command>"
      rationale: "<requirement this gate enforces>"
      source_requirement: "<quote or paraphrase>"
      required: true
  soft_gates:
    - name: "<kebab-case-name>"
      type: "command | rubric | checklist"
      command: "<optional>"
      rubric: "<optional>"
      rationale: "<why warning is useful>"
  human_gates:
    - name: "<kebab-case-name>"
      checklist:
        - "<approval criterion>"
      rationale: "<why human decision is required>"
  rubric_gates:
    - name: "<kebab-case-name>"
      rubric: |
        <independent review rubric>
      pass_condition: "<what counts as pass>"
  ungated_requirements:
    - requirement: "<requirement not yet covered by a gate>"
      reason: "<why no deterministic gate exists yet>"
      suggested_gate: "<human/rubric/checker suggestion>"
  gate_policy:
    max_attempts: 3
    on_required_gate_failed: "fix_implementation_first"
    on_gate_disputed: "ask_user_or_contract_owner"
    done_requires: "all required hard gates pass; human gates resolved; ungated requirements reported"
```

If the project has a runtime that can execute gates, keep the schema machine-consumable. If this is a human-readable spec only, keep the same headings and tables.

## Project command resolution

Do not hard-code commands in the generic skill. Resolve them from the project.

Look for:

- `package.json` scripts: test, typecheck, lint, build;
- `pyproject.toml`, `tox.ini`, `noxfile.py`, `pytest.ini`;
- `Makefile`, `Justfile`, `Taskfile.yml`;
- `.github/workflows/*`, `.gitlab-ci.yml`, CI config;
- repo docs: `CLAUDE.md`, `AGENTS.md`, README;
- existing scripts under `scripts/`, `bin/`, `tools/`.

If no command exists for a requirement, suggest adding a small checker instead of leaving it as prose.

Example:

```text
Requirement: generated report must be under 2000 words.
Good gate: add/use `check-word-count` and run it on the generated artifact.
Bad gate: "review report length manually" when a script can count words.
```

## Anti-patterns

Do not:

- skip the spec/PRD/contract step for behavior changes and start editing product code;
- use a smoke test when the requirement needs a semantic assertion;
- mark a subjective requirement as deterministic;
- let the coder remove, skip, or weaken required gates;
- hide skipped gates in the final summary;
- claim completion without command output or reviewer evidence;
- use only happy-path gates when the requirement is about failure modes;
- ignore "must not change existing behavior" requirements;
- make a gate depend on private local state unless the contract says so.

## Gate review checklist

When asked to review gates, answer these questions:

1. Coverage: does each requirement have at least one gate or explicit ungated note?
2. Independence: would the gate fail for a wrong implementation, or does it just mirror current code?
3. Strength: does it test the semantic requirement, not just file existence or no-throw behavior?
4. Negative constraints: are "must not" and compatibility requirements covered?
5. Project fit: are commands real for this repo?
6. Ownership: are hard gates frozen in the contract, not editable by the coder?
7. Evidence: will the final report show pass/fail/skipped/warning status?
8. Recovery: is there a policy for failed gates and disputed gates?

Use this verdict format:

```yaml
gate_review:
  verdict: "pass | needs_changes | fail"
  coverage_score: "<0-10>"
  missing_gates:
    - requirement: "<requirement>"
      suggested_gate: "<gate>"
  weak_gates:
    - gate: "<name>"
      issue: "<why it is weak>"
      stronger_gate: "<replacement>"
  disputed_gates:
    - gate: "<name>"
      question: "<what user/contract owner must decide>"
  ready_for_execution: true
```

## Coder behavior under docs-first/gate-first development

When coding from a spec and gate contract:

1. Read the relevant spec/PRD/issue and the full gate contract first.
2. Do not broaden scope beyond the spec unless the user changes the contract.
3. Do not delete, skip, or loosen required gates.
4. If a required gate appears wrong, stop and ask the contract owner. Do not silently edit it.
5. When a gate fails, fix the implementation first.
6. If changing a test/checker is truly necessary, explain why the original gate was invalid and ask for approval.
7. Keep the final summary evidence-based: list gates run, status, command, and relevant output.

## Gate failure report format

Use this when feeding failures back to an agent.

```yaml
gate_failure_report:
  attempt: 1
  failed_gates:
    - name: "<gate-name>"
      type: "command"
      command: "<command>"
      exit_code: 1
      output_excerpt: |
        <relevant output>
      likely_cause: "<short diagnosis if known>"
      instruction: "Fix the implementation to satisfy this gate. Do not remove or weaken the gate."
  passed_gates:
    - name: "<gate-name>"
  skipped_gates:
    - name: "<gate-name>"
      reason: "<why skipped>"
```

## Final report format

```markdown
## Gate-first completion report

Status: DONE | DONE_WITH_WARNINGS | BLOCKED | FAILED_AFTER_RETRIES

### Gate summary

| Gate | Type | Command/Rubric | Status | Evidence |
|---|---|---|---|---|
| typecheck | command | `npm run typecheck` | ✅ passed | exit 0 |
| docs-under-2000 | command | `check-word-count output.md --max 2000` | ❌ failed | 2381/2000 words |
| visual-approval | human | checklist | ⏸ waiting | needs user approval |

### Ungated requirements

- `<requirement>` — `<why ungated and suggested follow-up>`

### Implementation summary

- `<what changed>`

### Next action

- `<merge / approve / fix failed gate / add checker>`
```

## Cross-project boundary

This skill is generic. Put project facts elsewhere:

| Layer | Owns | Examples |
|---|---|---|
| This skill | method and protocol | gate taxonomy, output schema, anti-patterns |
| Project docs/config | project facts | `npm test`, `pytest`, `go test ./...`, file limits |
| Execution contract | task-specific gates | doc under 2000 words, new route returns 404 on missing ID |
| Runtime/CI | enforcement | exit code, logs, retry loop, dashboard status |

If a project has no gate runner, still produce the gate contract and instruct the agent/user to run the commands manually.
