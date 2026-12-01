# Gate Failure Report Template

Use this to feed failed gate evidence back to an implementation agent.

```yaml
gate_failure_report:
  attempt: 1
  contract_id: "<optional>"

  failed_gates:
    - name: ""
      type: "command"
      command: ""
      exit_code: 1
      output_excerpt: |

      likely_cause: ""
      instruction: "Fix the implementation to satisfy this gate. Do not remove, skip, or weaken the gate."

  passed_gates:
    - name: ""
      evidence: "exit 0"

  skipped_gates:
    - name: ""
      reason: ""
      owner_needed: ""

  agent_instructions:
    - "Read the failed gate output before editing."
    - "Fix implementation first."
    - "Do not broaden scope."
    - "If the gate itself is invalid, ask the contract owner instead of changing it."
```
