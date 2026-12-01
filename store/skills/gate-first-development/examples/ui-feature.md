# Example: UI Feature

## Requirement

Add a billing summary card to the account page. It must render on desktop and mobile, show loading and error states, and must not break existing account settings.

## Gate contract excerpt

```yaml
hard_gates:
  - name: account-page-tests
    type: command
    command: "<project test command for account page>"
    rationale: "Existing account settings and new billing summary behavior are covered."
    source_requirement: "must not break existing account settings"
    required: true

  - name: billing-summary-states
    type: command
    command: "<component/browser test covering loaded, loading, and error states>"
    rationale: "The card handles realistic API states."
    source_requirement: "show loading and error states"
    required: true

  - name: responsive-smoke
    type: browser_check
    command: "<browser/visual check at desktop and mobile viewport>"
    rationale: "Checks the explicit desktop/mobile requirement."
    source_requirement: "render on desktop and mobile"
    required: true

human_gates:
  - name: visual-approval
    checklist:
      - "Billing card hierarchy feels acceptable in the account page."
      - "Mobile layout is readable without horizontal scrolling."
    rationale: "Aesthetic fit needs human review unless the project has visual diff thresholds."

ungated_requirements:
  - requirement: "Looks premium / on-brand"
    reason: "Subjective without a design-system rubric or visual regression baseline."
    suggested_gate: "Add rubric gate or human design review."
```

## Review notes

- Do not use only a screenshot check if the requirement includes error/loading state behavior.
- Do not mark visual taste as deterministic unless a visual regression baseline exists.
- Browser checks should name viewports and target routes.
