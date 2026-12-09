# System Map — How to Walk

One job: let an agent answer "what is X", "how does Y move", and "what else moves if I change X" in under 8,000 tokens without slurping `src/`.

## Universes

| Universe | Meaning |
| :--- | :--- |
| `live` | In force on `master`. Implement and cite against these. |
| `leftover` | Present on disk, no longer the primary path (e.g., legacy JSON-envelope parser path used in mocked unit tests, or `_archive/testapi.py`). Touch only when that path is in scope. |
| `ghost` | Named in types or docs, not wired at runtime. Do not implement against these. |

## Walk Order

1. Start at [AGENTS.md](AGENTS.md) to resolve product vs code names.
2. For a planned change, open [effects/CONTEXT.md](effects/CONTEXT.md) first to see which object/process cards to read.
3. Open only the relevant cluster `_index.md` via [objects/CONTEXT.md](objects/CONTEXT.md), then the 1–3 cards you need.
4. Follow `See` links to the real `src/` file before editing. If a card and the code disagree, the code wins — update the card.

## Maintenance Commands (run from `map/`)

- Rebuild cluster indexes: `python3 -I _tools/index.py objects/<cluster>`
- Verify all relative links resolve: `python3 -I _tools/links.py`
- Run full doc health & drift check (from repo root): `npm run docs:check`
