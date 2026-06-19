import json
import importlib.util
from pathlib import Path

# Load nodes.py directly without importing the package __init__ (which pulls in
# ComfyUI web glue). Heavy deps (torch / folder_paths / nodes.LoraLoader) are
# imported lazily inside the apply method, so the module imports fine here and
# we exercise only the pure helpers.
ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("plp_nodes", ROOT / "nodes.py")
plp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plp)
Node = plp.PowerLoraPlus


# ---- _parse_config ---------------------------------------------------------
def test_parse_valid():
    cfg = {"mode": "separate",
           "loras": [{"on": True, "lora": "a.safetensors", "strength": 0.8, "strengthTwo": 0.6}]}
    assert plp._parse_config(json.dumps(cfg)) == cfg


def test_parse_garbage_returns_empty():
    empty = {"mode": "single", "loras": []}
    assert plp._parse_config("") == empty
    assert plp._parse_config("not json {{{") == empty
    assert plp._parse_config("null") == empty


def test_parse_bare_list_is_wrapped():
    out = plp._parse_config(json.dumps([{"on": True, "lora": "a", "strength": 1.0}]))
    assert out["mode"] == "single"
    assert out["loras"][0]["lora"] == "a"


def test_parse_double_encoded():
    inner = {"mode": "single", "loras": [{"on": True, "lora": "a", "strength": 1.0}]}
    out = plp._parse_config(json.dumps(json.dumps(inner)))
    assert out["loras"][0]["lora"] == "a"


# ---- _normalize_rows -------------------------------------------------------
def test_normalize_coerces_types():
    cfg = {"mode": "x", "loras": [
        {"on": "yes", "lora": "a.safetensors", "strength": "0.5"},   # strings -> coerced
        {"lora": "b.safetensors"},                                   # defaults filled
        "garbage",                                                   # dropped
        {"on": True},                                                # no lora -> dropped
    ]}
    rows = plp._normalize_rows(cfg)
    assert rows == [
        {"on": True, "lora": "a.safetensors", "strength": 0.5, "strengthTwo": None},
        {"on": True, "lora": "b.safetensors", "strength": 1.0, "strengthTwo": None},
    ]


def test_normalize_keeps_separate_clip_strength():
    cfg = {"loras": [{"on": False, "lora": "a", "strength": 0.8, "strengthTwo": 0.3}]}
    rows = plp._normalize_rows(cfg)
    assert rows[0]["on"] is False and rows[0]["strengthTwo"] == 0.3


# ---- _effective_config -----------------------------------------------------
def test_effective_input_overrides_own():
    own = json.dumps({"mode": "single", "loras": [{"on": True, "lora": "own", "strength": 1.0}]})
    inp = json.dumps({"mode": "single", "loras": [{"on": True, "lora": "driven", "strength": 0.5}]})
    cfg = plp._effective_config(own, inp)
    assert [r["lora"] for r in cfg["loras"]] == ["driven"]


def test_effective_empty_input_uses_own():
    own = json.dumps({"mode": "single", "loras": [{"on": True, "lora": "own", "strength": 1.0}]})
    for empty in (None, "", "   ", "{}"):
        cfg = plp._effective_config(own, empty)
        assert [r["lora"] for r in cfg["loras"]] == ["own"]


# ---- _resolve_lora_file ----------------------------------------------------
def test_resolve_exact_and_subdir():
    avail = ["ideogram/realism.safetensors", "detail.safetensors"]
    assert plp._resolve_lora_file("ideogram/realism.safetensors", avail) == "ideogram/realism.safetensors"
    # bare basename resolves to the subdir'd file
    assert plp._resolve_lora_file("realism.safetensors", avail) == "ideogram/realism.safetensors"
    # case-insensitive
    assert plp._resolve_lora_file("DETAIL.safetensors", avail) == "detail.safetensors"


def test_resolve_miss_returns_none():
    assert plp._resolve_lora_file("nope.safetensors", ["a.safetensors"]) is None
    assert plp._resolve_lora_file("", ["a.safetensors"]) is None


# ---- _apply_plan -----------------------------------------------------------
def test_apply_plan_filters_and_resolves():
    avail = ["a.safetensors", "b.safetensors"]
    cfg = {"mode": "single", "loras": [
        {"on": True,  "lora": "a.safetensors", "strength": 0.8, "strengthTwo": None},
        {"on": False, "lora": "b.safetensors", "strength": 1.0, "strengthTwo": None},  # off
        {"on": True,  "lora": "a.safetensors", "strength": 0.0, "strengthTwo": None},  # zero
        {"on": True,  "lora": "missing.safetensors", "strength": 1.0},                 # unresolved
    ]}
    plan = plp._apply_plan(cfg, avail)
    assert plan == [{"file": "a.safetensors", "strength_model": 0.8, "strength_clip": 0.8}]


def test_apply_plan_separate_clip_strength():
    avail = ["a.safetensors"]
    cfg = {"loras": [{"on": True, "lora": "a.safetensors", "strength": 0.8, "strengthTwo": 0.3}]}
    plan = plp._apply_plan(cfg, avail)
    assert plan == [{"file": "a.safetensors", "strength_model": 0.8, "strength_clip": 0.3}]


def test_apply_plan_zero_model_nonzero_clip_kept():
    avail = ["a.safetensors"]
    cfg = {"loras": [{"on": True, "lora": "a.safetensors", "strength": 0.0, "strengthTwo": 0.5}]}
    plan = plp._apply_plan(cfg, avail)
    assert plan == [{"file": "a.safetensors", "strength_model": 0.0, "strength_clip": 0.5}]


# ---- node interface --------------------------------------------------------
def test_input_types():
    t = Node.INPUT_TYPES()
    assert t["optional"]["model"][0] == "MODEL"
    assert t["optional"]["clip"][0] == "CLIP"
    assert t["optional"]["lora_config"][0] == "STRING"
    assert t["required"]["loras_data"][0] == "STRING"


def test_return_signature():
    assert Node.RETURN_TYPES == ("MODEL", "CLIP", "STRING")
    assert Node.RETURN_NAMES == ("MODEL", "CLIP", "lora_config")
