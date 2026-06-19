# PowerLoraPlus — design

**Date:** 2026-06-19

## Goal

A standalone ComfyUI custom node that stacks multiple LoRAs onto `MODEL`/`CLIP`
(like rgthree's *Power Lora Loader*), with its own DOM-based row UI, plus a
`lora_config` output/input so a second instance can **live-mirror** the first —
two loaders synchronized to the same settings in a workflow.

Not a clone of rgthree's canvas-widget internals (those are ~600 lines tightly
coupled to rgthree's framework). The UI is rebuilt as a self-contained DOM
widget; the feature set matches the parts we want.

## Node

- **Class:** `PowerLoraPlus` — display name *Power Lora Plus*, category `loaders`.
- **Inputs (all optional):**
  - `model` (MODEL)
  - `clip` (CLIP)
  - `lora_config` (STRING, `forceInput`) — JSON config from another node.
- **Outputs:**
  - `MODEL`, `CLIP`
  - `lora_config` (STRING) — the effective config as JSON.
- **Hidden widget `loras_data`** (STRING/JSON) — the rows; the single source of
  truth, serialized with the workflow.

## Config schema

```json
{
  "mode": "single",
  "loras": [
    { "on": true,  "lora": "realism.safetensors", "strength": 0.8, "strengthTwo": null },
    { "on": false, "lora": "detail.safetensors",   "strength": 1.0, "strengthTwo": 0.6 }
  ]
}
```

- `mode`: `"single"` (one strength = model & clip) or `"separate"` (model +
  separate clip strength). Display-level; affects whether the clip field shows.
- `strengthTwo`: separate clip strength; `null` ⇒ clip uses `strength`.

## UI (DOM widget)

Each row: `[✓ enable] [lora dropdown] [strength] [clip strength*]  [✕]`.
Plus **+ Add Lora** button and a node-level **Single ↔ Separate** toggle.
`*` clip strength shown only in separate mode.

Out of scope: drag-reorder, civitai *Show Info* / trigger words.

## Sync — live mirror + run-time

- **Master**: the node you edit. Its `loras_data` is emitted on `lora_config`.
- **Follower**: has `lora_config` input connected. Its JS resolves the source
  node via the input link, reads the master's `loras_data` **on every redraw**,
  renders it **read-only / greyed** ("driven by input"), and disables editing.
  Live mirror works PowerLoraPlus → PowerLoraPlus (source must be a
  PowerLoraPlus for the *editor* mirror; any STRING works at run time).
- **Run time (Python)**: if `lora_config` input is present and non-empty, parse
  and apply **that**; otherwise apply own `loras_data`. The emitted
  `lora_config` output reflects whichever was effective.

## Apply logic (Python)

For each row where `on` is true, the file resolves, and at least one strength is
non-zero: apply via Comfy's `LoraLoader().load_lora(model, clip, lora,
strength_model, strength_clip)`. `strength_clip` = `strengthTwo` if set else
`strength` (0 when no clip). Missing files → warn and skip. Order = row order.

## Files

- `__init__.py` — `NODE_CLASS_MAPPINGS`, `WEB_DIRECTORY = "./web"`.
- `nodes.py` — node class + **pure helpers** (no torch import at module top):
  - `_parse_config(s)` → dict `{mode, loras:[...]}` (tolerant of junk → empty).
  - `_normalize_rows(cfg)` → clean list of validated rows.
  - `_effective_config(own_data, lora_config_input)` → which config to apply +
    serialize for the output.
  - `_resolve_lora_file(name)` → matched filename or None (folder_paths;
    fuzzy/basename match like rgthree's `get_lora_by_filename`).
- `web/power_lora_plus.js` — DOM widget UI, add/remove rows, single/separate
  toggle, follower live-mirror + lock.
- `tests/test_node.py` — unit tests for the pure helpers and the node signature.
- `README.md`.

## Testing

Pure helpers are unit-tested without ComfyUI: parse/normalize tolerant of
garbage, effective-config precedence (input overrides own), strength→clip
fallback, file resolution match/miss, INPUT/RETURN signature. Torch and
`folder_paths` are imported lazily so tests run standalone.
