"""PowerLoraPlus — stack multiple LoRAs onto MODEL/CLIP with a DOM row editor and
a `lora_config` output/input so a second node live-mirrors the first.

Heavy deps (torch via comfy's LoraLoader, folder_paths) are imported lazily
inside `load_loras` so the pure helpers below stay unit-testable standalone.
"""
import json
import os

_DEFAULT = {"mode": "single", "loras": []}


# ---------- pure helpers ----------

def _coerce_float(v, default=0.0):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _coerce_bool(v):
    if isinstance(v, bool):
        return v
    if isinstance(v, str):
        return v.strip().lower() in ("1", "true", "yes", "on")
    return bool(v)


def _parse_config(s):
    """Parse a config string into {mode, loras:[...]}. Tolerant of junk, bare
    lists, and doubly-encoded JSON. Always returns a dict with both keys."""
    if not isinstance(s, str) or not s.strip():
        return dict(_DEFAULT)
    try:
        v = json.loads(s)
    except (json.JSONDecodeError, ValueError):
        return dict(_DEFAULT)
    if isinstance(v, str):  # doubly-encoded
        return _parse_config(v)
    if isinstance(v, list):
        return {"mode": "single", "loras": v}
    if not isinstance(v, dict):
        return dict(_DEFAULT)
    return {"mode": v.get("mode", "single"), "loras": v.get("loras", [])}


def _normalize_rows(cfg):
    """Return a clean list of rows. Drops non-dicts and rows without a lora
    name; coerces on/strength/strengthTwo to their canonical types."""
    rows = []
    for r in (cfg.get("loras") if isinstance(cfg, dict) else None) or []:
        if not isinstance(r, dict):
            continue
        name = r.get("lora")
        if not isinstance(name, str) or not name.strip():
            continue
        two = r.get("strengthTwo", None)
        rows.append({
            "on": _coerce_bool(r.get("on", True)),
            "lora": name,
            "strength": _coerce_float(r.get("strength", 1.0), 1.0),
            "strengthTwo": None if two is None else _coerce_float(two),
        })
    return rows


def _effective_config(own_data, lora_config_input):
    """Pick which config to apply. A non-empty `lora_config` input wins;
    otherwise the node's own data. Returns a normalized {mode, loras} dict."""
    chosen = None
    if isinstance(lora_config_input, str) and lora_config_input.strip():
        parsed = _parse_config(lora_config_input)
        if parsed.get("loras"):
            chosen = parsed
    if chosen is None:
        chosen = _parse_config(own_data)
    return {"mode": chosen.get("mode", "single"), "loras": _normalize_rows(chosen)}


def _resolve_lora_file(name, available):
    """Match a requested lora name against the available files. Tries exact,
    then case-insensitive, then basename (so a bare name finds a subdir'd file).
    Returns the available filename or None."""
    if not isinstance(name, str) or not name.strip():
        return None
    if name in available:
        return name
    lower = name.lower()
    by_lower = {a.lower(): a for a in available}
    if lower in by_lower:
        return by_lower[lower]
    base = os.path.basename(lower)
    for a in available:
        if os.path.basename(a.lower()) == base:
            return a
    return None


def _apply_plan(cfg, available):
    """Build the ordered list of loras to actually apply: enabled, resolvable,
    with at least one non-zero strength. clip strength falls back to model."""
    plan = []
    for r in _normalize_rows(cfg):
        if not r["on"]:
            continue
        resolved = _resolve_lora_file(r["lora"], available)
        if resolved is None:
            continue
        sm = r["strength"]
        sc = r["strengthTwo"] if r["strengthTwo"] is not None else sm
        if sm == 0 and sc == 0:
            continue
        plan.append({"file": resolved, "strength_model": sm, "strength_clip": sc})
    return plan


# ---------- ComfyUI node ----------

class PowerLoraPlus:
    """Apply a stack of LoRAs to MODEL/CLIP, with a lora_config out/in for sync."""

    CATEGORY = "loaders"
    FUNCTION = "load_loras"
    RETURN_TYPES = ("MODEL", "CLIP", "STRING")
    RETURN_NAMES = ("MODEL", "CLIP", "lora_config")

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "loras_data": ("STRING", {"default": json.dumps(_DEFAULT)}),
            },
            "optional": {
                "model": ("MODEL",),
                "clip": ("CLIP",),
                "lora_config": ("STRING", {"forceInput": True}),
            },
        }

    def load_loras(self, loras_data="{}", model=None, clip=None, lora_config=None):
        import folder_paths
        from nodes import LoraLoader

        cfg = _effective_config(loras_data, lora_config)
        available = folder_paths.get_filename_list("loras")
        plan = _apply_plan(cfg, available)

        loader = LoraLoader()
        for item in plan:
            strength_clip = item["strength_clip"] if clip is not None else 0
            if model is None:
                continue
            model, clip = loader.load_lora(
                model, clip, item["file"], item["strength_model"], strength_clip
            )

        out_json = json.dumps(cfg)
        return {"ui": {"lora_config": [out_json]}, "result": (model, clip, out_json)}


NODE_CLASS_MAPPINGS = {"PowerLoraPlus": PowerLoraPlus}
NODE_DISPLAY_NAME_MAPPINGS = {"PowerLoraPlus": "Power Lora Plus"}
