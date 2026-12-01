# Gate Contract Template

Use this template in specs, issue bodies, PRDs, or runtime execution contracts.

```yaml
gate_contract:
  task_title: ""
  scope:
    included:
      - ""
    excluded:
      - ""

  hard_gates:
    - name: ""
      type: "command"
      command: ""
      rationale: ""
      source_requirement: ""
      required: true

  soft_gates:
    - name: ""
      type: "rubric"
      rubric: ""
      rationale: ""

  human_gates:
    - name: ""
      checklist:
        - ""
      rationale: ""

  rubric_gates:
    - name: ""
      rubric: |

      pass_condition: ""

  ungated_requirements:
    - requirement: ""
      reason: ""
      suggested_gate: ""

  gate_policy:
    max_attempts: 3
    on_required_gate_failed: "fix_implementation_first"
    on_gate_disputed: "ask_user_or_contract_owner"
    done_requires: "all required hard gates pass; human gates resolved; ungated requirements reported"
```

## Notes

- Keep command gates project-specific. Resolve commands from the target repo.
- Quote or paraphrase the source requirement for every gate.
- If a requirement cannot be gated deterministically, put it under `ungated_requirements` with a human/rubric follow-up.
- Required gates are contract-owned. Implementation agents can propose changes, but cannot weaken them unilaterally.
