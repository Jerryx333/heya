---
name: first-principles
description: "Rebuild ambiguous, costly, constrained, or convention-bound decisions from verified fundamentals: separate facts from assumptions, classify constraints, reconstruct options, and design a decisive test. Use for 第一性原理、从底层/从零看、重新想、拆解假设、这是真约束吗、为什么这么贵、不要照搬行业惯例, or rethinking a product, strategy, process, cost, requirement, or architecture. Do not use for routine execution, factual lookup, active incidents, or small settled fixes unless explicitly requested."
---

# First Principles

Solve the actual problem from the strongest available truths. Treat existing solutions and analogies as evidence or idea generators, never as unquestioned requirements.

## Select the depth

- Use a **quick pass** for a narrow, reversible decision: expose the key assumption, identify the real constraint, propose one better framing and one test.
- Use a **deep pass** for strategy, architecture, high cost, high uncertainty, or explicit requests for deep analysis: execute the full workflow.
- Use an **interactive pass** only when the user asks to be coached. Ask one Socratic question at a time; otherwise make reasonable assumptions, label them, and continue.

## Execute the workflow

### 1. Define the outcome

Restate the problem as an outcome rather than an inherited solution.

- Preserve the user's actual objective and definition of success.
- Separate **function** from **form**: “reliably notify users” is a function; “build a mobile app” is a form.
- Name the unit of optimization: cost, time, reliability, learning, user value, risk, or another measurable result.

### 2. Build a reality ledger

Inspect relevant artifacts and obtain current evidence when the answer depends on code, documents, prices, regulations, users, or other changing facts. Do not reason from memory when reality is queryable.

Classify material claims:

| Class | Meaning |
|---|---|
| Known | Directly observed or supported by reliable evidence |
| Inferred | Derived from a model, pattern, or analogy |
| Unknown | Missing information that may change the answer |
| Assumed | Temporarily accepted so work can continue; must be testable |

Never present an inference or assumption as a known fact.

### 3. Expose inherited assumptions

List the requirements, conventions, analogies, and hidden premises embedded in the current framing. Pay special attention to statements containing “must,” “always,” “standard,” “users won't,” “too expensive,” or “impossible.”

For each important premise ask:

1. What evidence supports it?
2. What would be true if it were false?
3. Who chose it, and for what original reason?
4. What observation would disprove it?

### 4. Classify constraints accurately

Do not reduce every problem to “physics versus convention.” Use these classes:

| Constraint | Treatment |
|---|---|
| Immutable | Logic, mathematics, physical limits; accept and design around it |
| Externally fixed | Current law, contract, platform rule, deadline; respect now and identify the owner or change path |
| Resource | Time, money, talent, compute; quantify and consider reallocation or tradeoffs |
| Behavioral | Human needs, incentives, habits, coordination; model as uncertain but real |
| Design choice | Architecture, process, vendor, interface, organization; challenge directly |
| Unvalidated belief | A prediction without adequate evidence; turn into an experiment |

Evaluate controllability within the user's authority and time horizon. Something theoretically changeable may still be fixed for this decision.

### 5. Find causal fundamentals

Decompose until reaching facts that both survive challenge and explain the outcome.

- Identify necessary inputs, transformations, outputs, bottlenecks, incentives, and failure conditions.
- Distinguish a component list from a causal explanation. “Made of X” is not enough; explain why X produces or constrains the result.
- Stop decomposing when another layer would not change the decision or proposed experiment.
- State the smallest set of fundamentals from which the recommendation follows.

### 6. Establish bounds

Where cost, performance, capacity, or time matters, estimate both:

- **Theoretical bound**: the limit if avoidable friction disappeared.
- **Practical bound**: the reachable limit after reliability, safety, coordination, capital, switching, and transaction costs.

Use ranges and explicit assumptions instead of false precision. Do not invent cost allocations, market prices, performance figures, or thresholds to make the analysis look complete. Obtain them from evidence when possible; otherwise label every number as an illustrative scenario or an assumption requiring validation. Explain the gap between current performance and the practical bound.

### 7. Reconstruct from the outcome

Build from the fundamentals rather than patching the inherited form.

- First consider deletion: what requirement, step, component, or abstraction need not exist?
- Generate materially different approaches when the problem warrants alternatives: deletion, substitution, recombination, or redesign.
- Use analogies only after the fundamentals are explicit. Import mechanisms, not surface forms.
- Compare options against the user's objective, real constraints, reversibility, second-order effects, and migration cost.
- Prefer the simplest option that satisfies the actual constraints. Do not reinvent a mature solution without a plausible gain.

### 8. Attempt to falsify the result

Before recommending:

- State the strongest opposing explanation or conventional solution.
- Name the specific evidence that would reverse the conclusion.
- Check whether ignored regulation, reliability work, human behavior, or transaction cost explains the apparent opportunity.
- Reduce confidence when decisive data is unavailable.

### 9. Design the decisive test

Convert the most important uncertainty into the smallest safe experiment:

- hypothesis and falsification condition;
- metric and threshold;
- cheapest representative test;
- decision after pass, fail, or ambiguous result.

Prefer evidence-producing action over additional abstract analysis.

## Produce the answer

Adapt detail to the task, but normally include:

```markdown
## 真正的问题
[Outcome, success measure, and corrected framing]

## 事实账本
- 已知：...
- 推断：...
- 未知：...
- 暂定假设：...

## 假设与约束
| Premise | Classification | Evidence | Challenge or treatment |

## 第一性事实
1. ...

## 从底层重建
[Options, comparison, and recommendation]

## 证伪与实验
- 可能推翻结论的证据：...
- 最小实验：...
- 通过/失败后的动作：...
```

For a quick pass, compress this to: **核心假设 → 基本事实 → 重建方案 → 最小实验**.

## Preserve action boundaries

- If asked to analyze, explain the reasoning and test; do not silently implement the recommendation.
- If asked to build or change, apply the analysis briefly, then implement and verify within scope.
- In incidents, stabilize with known procedures first; use first principles for diagnosis or post-incident redesign unless explicitly directed otherwise.
- State uncertainty plainly. First-principles structure does not make missing data disappear.

For domain-specific decomposition patterns and examples, read [references/domain-patterns.md](references/domain-patterns.md) only when the matching domain would materially improve the analysis.
