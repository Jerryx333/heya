# Gate Review Template

Use this when reviewing whether a task's gates are strong enough before implementation.

```yaml
gate_review:
  verdict: "pass | needs_changes | fail"
  coverage_score: "0-10"
  summary: ""

  missing_gates:
    - requirement: ""
      why_it_matters: ""
      suggested_gate: ""

  weak_gates:
    - gate: ""
      issue: ""
      stronger_gate: ""

  disputed_gates:
    - gate: ""
      question: ""
      recommendation: ""

  project_command_gaps:
    - needed_check: ""
      current_project_support: ""
      suggested_checker: ""

  ready_for_execution: false
```

## Review checklist

- Does every MUST / MUST NOT / limit / compatibility requirement map to a gate?
- Would the gate fail for a wrong implementation?
- Is the gate independent from the implementation strategy?
- Are negative constraints and regression risks covered?
- Are subjective requirements placed under human/rubric gates?
- Are commands real for this repo?
- Is the final done condition evidence-based?
