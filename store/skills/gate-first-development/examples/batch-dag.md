# Example: Batch / DAG Work

## Requirement

Implement features A, B, and C in parallel if safe. Each feature should have independent validation, and the final combined branch must pass the full project test suite.

## Gate contract excerpt

```yaml
gate_contract:
  task_title: "Batch A/B/C"
  hard_gates:
    - name: full-project-test-suite
      type: command
      command: "<project full test command>"
      rationale: "Fan-in validation after merging parallel work."
      source_requirement: "final combined branch must pass full project test suite"
      required: true

  child_contracts:
    - node: "A"
      conflict_domain: ["auth UI"]
      hard_gates:
        - name: "a-node-tests"
          type: command
          command: "<focused test for A>"
          required: true

    - node: "B"
      conflict_domain: ["billing API"]
      hard_gates:
        - name: "b-node-tests"
          type: command
          command: "<focused test for B>"
          required: true

    - node: "C"
      conflict_domain: ["docs"]
      hard_gates:
        - name: "c-doc-checks"
          type: command
          command: "<focused docs check for C>"
          required: true

  gate_policy:
    max_attempts: 3
    on_required_gate_failed: "retry_node_or_fan_in_agent"
```

## Review notes

- Worktrees isolate files; they do not prove parallel safety.
- Parallel nodes need conflict-domain analysis before dispatch.
- Child gates prove local correctness. Fan-in gates prove the merged result.
- If two nodes touch the same state machine, schema, or shared parser, prefer serial execution.
