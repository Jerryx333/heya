# Divide work across AI model providers

[简体中文](multi-ai.zh-CN.md)

| Role | Scope |
| --- | --- |
| Write code | Give one writer permission to edit the intended workspace. Check its diff and rerun the acceptance tests. |
| Review | Give a read-only reviewer the diff, relevant files and acceptance criteria. Ask for evidence and verify findings before making changes. |
| Draft | Use text mode for outlines, edits or summaries. Provide only the relevant material and check the returned text. |
| Panel | Ask models from several makers to assess the same brief independently. Compare their evidence and retain unresolved disagreements. |

Choose a reviewer from a different **model maker** than the writer to reduce shared blind spots. Different tools or access providers can use the same underlying model. Count a reviewer as independent only when you can verify its model maker. If the writer changes during a retry, check the pairing again.

## Heya

Merge the [Heya configuration fragment](../examples/multi-ai/heya.config.fragment.json) into an existing `config.json` that uses `seats` and `seatRoles`. Keep the rest of the configuration, including a valid `agent.seat` and `agent.runtime: "hc"`. For example, `agent.seat: "writer"` uses the writer seat to run Heya's main chat. The role arrays list seat names in preference order. For Agent Catalog configurations (`agentCatalogVersion: 1`), set the corresponding Change, Check and Research choices and backups in Heya. The catalog format and the fragment use mutually exclusive fields. See the [Agent Catalog design](design/agent-catalog.md).

The fragment describes seat identity and role preference. Heya's `private` and `cost` fields describe seat eligibility and cost. Enforce filesystem permissions in the actual runner.

## aiw

Merge the [seat example](../examples/multi-ai/seats.local.json) into `~/.config/aiw/seats.local.json` and the [rule example](../examples/multi-ai/router-rules.local.json) into `~/.config/aiw/router-rules.local.json`. Alternatively, point `AIW_CONFIG` and `AIW_ROUTER_RULES` at the corresponding files. Use these files for a separately configured aiw installation. Same-ID local rules replace the shipped rules, including their match patterns.

- Set candidate order in each applicable group under `roles` using `write`, `review` and `draft`. The example shows `roles.default`, which applies when aiw detects no main assistant. Detected assistants use their own group. Run a text panel with `aiw panel <workdir> 600 <brief-file> --text`, using the eligible members of `panel_default`.
- Set `fallback` per starting seat as an ordered list of alternatives for eligible failures. The example leaves these lists empty until substitutes have been vetted. Keep substitutes within the same authorization, data access and cost limits. Before retrying a write with another seat, verify that the original writer stopped and inspect any partial changes. Check reviewer independence after substitution.
- Replace the provider and model placeholders and confirm each runner's capabilities before clearing `disabled`. Use only verified free models for free seats. In aiw, `free_only` declares that the seat is intended to use free models only. Verify all of its configured model choices before enabling it. `free_guard` adds runtime billing detection where supported. Keep paid seats out of free-only fallback lists. Use `max_concurrency` to limit simultaneous runs per seat, and pause a seat if access or billing becomes uncertain.
- `ro_only` restricts aiw's execution mode. A seat without a verified OS sandbox can read local files and should be treated as having write-level trust. For repository review, require an enforced read-only sandbox with an appropriate read scope. Share a minimal text excerpt with seats that only need text.

Include the task background, acceptance criteria and the path to the repository spec, typically `docs/spec.md`, in each brief. Keep credentials and personal data out of prompts and attachments.
