# Twiggy Genie Evaluation Report

- Generated: 2026-12-23T05:51:02.375Z
- Intents: 40
- Task success: 100%
- Constraint violations: 0
- Allergen-related violations: 0
- Diet-related violations: 0
- Average tool calls: 1.15
- Average latency: 92 ms
- Provider cost estimate: $0.0000

## Failure Groups


## Real Failure Example

No failures remained in the final run.

During development, intent 5 (“10 paneer biryanis”) could miss a restaurant because search matched only restaurant names/cuisines rather than dish names. The server search now includes an `EXISTS` check across menu dish names, and high-value requests explicitly return confirmation guidance instead of claiming an order.