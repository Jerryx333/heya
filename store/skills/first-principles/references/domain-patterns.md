# Domain Patterns

Load only the section matching the current task. These are prompts for decomposition, not conclusions to copy.

## Contents

- Software and architecture
- Product and user experience
- Cost and pricing
- Process and operations
- Strategy and organization
- Personal decisions
- Compact examples
- Recurring failure modes

## Software and architecture

Translate requested technology into the capability it is supposed to provide.

- “We need microservices” → Which independently changing or scaling boundaries exist?
- “We need a queue” → What work must be decoupled, buffered, retried, or reordered?
- “We need real time” → What maximum staleness can the user actually tolerate?
- “We need Kubernetes” → Which scheduling, isolation, recovery, or deployment requirement demands it?

Inspect code, load, failure history, team boundaries, and deployment constraints. Treat compatibility and migration cost as real constraints. Compare a deletion option, a simpler conventional option, and a ground-up redesign. Favor mature primitives unless measured constraints rule them out.

## Product and user experience

Define the user job, triggering context, desired progress, and unacceptable friction before discussing features.

- Separate user statements from observed behavior.
- Challenge competitor parity and feature requests that prescribe form.
- Model trust, learning cost, habit, accessibility, and distribution as real behavioral constraints.
- Test the riskiest user-value assumption with a concierge flow, prototype, fake door, interview plus behavioral evidence, or another representative experiment.

Do not infer demand merely because a feature is technically possible.

## Cost and pricing

Break total cost into:

1. raw inputs;
2. transformation or labor;
3. capital and utilization;
4. quality, safety, and yield loss;
5. coordination and transaction cost;
6. distribution, risk, and margin.

Compare current cost with both material or compute floor and a practical delivered-cost floor. A large gap is a question to explain, not proof of waste. Validate quantities and current prices before using precise numbers.

If the user supplies only a total budget, present a cost equation and the data needed to allocate it. Any sample allocation must be labeled **illustrative, not observed** and must not be presented as a reliable forecast.

## Process and operations

Map inputs, required transformations, handoffs, queues, checks, rework, and output. For every step ask:

1. What failure does this prevent?
2. Is that failure still observed?
3. Could the cause be removed instead of inspected afterward?
4. Can steps be deleted or combined before being accelerated or automated?

Preserve controls required for safety, auditability, or rollback until an alternative control is proven.

## Strategy and organization

Identify objective, actors, incentives, scarce resources, feedback loops, and time horizon. Regulations, contracts, reputation, coordination, and political authority are not laws of nature, but they can dominate the practical solution.

Challenge market categories and organizational boundaries while checking:

- who benefits or loses;
- who can veto the change;
- what competitors or stakeholders do in response;
- whether the advantage survives imitation;
- which capability is the actual bottleneck.

## Personal decisions

Convert inherited scripts such as “I must follow this career path” into desired outcomes and constraints. Separate values from social convention, but do not pretend emotion, relationships, health, or obligations are removable engineering parts.

Use reversible experiments where possible: a short project, conversation, shadowing period, trial schedule, or capped commitment. Avoid manufactured numerical precision for values that require judgment.

## Compact examples

### Requirement

Claim: “The service must support 10,000 concurrent users.”

- Known: observed peak is 850.
- Unknown: signed growth commitments.
- Classification: resource requirement based on an unvalidated forecast.
- Reconstruction: design for current load with a measured scaling threshold.
- Test: load-test the next 3× forecast and document the scale-out trigger.

### Expensive workflow

Claim: “Every release requires five manual approvals.”

- Function: prevent unsafe or unauthorized production changes.
- Hidden assumption: each approval independently reduces risk.
- Fundamental: risk reduction requires evidence, authority, rollback, and accountability—not necessarily five meetings.
- Reconstruction: automated evidence plus one accountable approval for high-risk changes; policy-based auto-release for low-risk changes.
- Test: shadow the proposed classification on historical releases and measure missed risks and delay reduction.

### Product request

Claim: “Users want a native app.”

- Function: complete a recurring task conveniently.
- Unknown: whether native capabilities or app-store distribution matter.
- Reconstruction: compare responsive web, PWA, thin native shell, and full native implementation.
- Test: prototype the critical workflow and measure completion, return rate, and missing native capabilities.

## Recurring failure modes

- Calling preferences or regulations “fake constraints.”
- Treating raw-material cost as delivered cost.
- Decomposing into parts without establishing causality.
- Rejecting useful precedent merely because it is precedent.
- Producing novelty without a migration path or falsifiable test.
- Continuing to ask “why” after further decomposition cannot change the decision.
- Using confident language to conceal unknown inputs.
