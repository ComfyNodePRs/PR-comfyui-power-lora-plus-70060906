import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const DEFAULT = { mode: "single", loras: [] };

// ---- shared lora list (fetched once) --------------------------------------
let LORA_LIST = null;
let LORA_LIST_PROMISE = null;
function loadLoraList() {
  if (LORA_LIST) return Promise.resolve(LORA_LIST);
  if (!LORA_LIST_PROMISE) {
    LORA_LIST_PROMISE = api
      .fetchApi("/object_info/LoraLoader")
      .then((r) => r.json())
      .then((d) => {
        LORA_LIST = d?.LoraLoader?.input?.required?.lora_name?.[0] || [];
        return LORA_LIST;
      })
      .catch(() => (LORA_LIST = []));
  }
  return LORA_LIST_PROMISE;
}

// ---- folder-aware lora picker ---------------------------------------------
function groupLorasByFolder(names, filter) {
  const f = (filter || "").toLowerCase();
  const groups = new Map();
  for (const raw of names || []) {
    const name = String(raw).replace(/\\/g, "/");
    if (f && !name.toLowerCase().includes(f)) continue;
    const i = name.lastIndexOf("/");
    const dir = i >= 0 ? name.slice(0, i) : "";
    const base = i >= 0 ? name.slice(i + 1) : name;
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push({ name: raw, base });
  }
  const dirs = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  return dirs.map((dir) => ({
    dir: dir === "" ? "(root)" : dir,
    items: groups.get(dir).sort((a, b) => a.base.localeCompare(b.base)),
  }));
}

function ensurePickerStyle() {
  if (document.getElementById("plp-picker-style")) return;
  const s = document.createElement("style");
  s.id = "plp-picker-style";
  s.textContent = `
    .plp-pick{position:fixed;z-index:10000;background:var(--comfy-menu-bg,#202020);
      border:1px solid #555;border-radius:6px;box-shadow:0 6px 24px rgba(0,0,0,.5);
      font:12px sans-serif;color:#ddd;display:flex;flex-direction:column;overflow:hidden;}
    .plp-pick input{margin:6px;padding:5px 7px;background:#111;border:1px solid #444;
      border-radius:4px;color:#eee;outline:none;}
    .plp-pick .plp-list{overflow:auto;max-height:320px;}
    .plp-pick .plp-grp{padding:3px 8px;font-size:10px;letter-spacing:.04em;
      color:#7bd;background:rgba(255,255,255,.04);position:sticky;top:0;}
    .plp-pick .plp-it{padding:4px 14px;cursor:pointer;white-space:nowrap;}
    .plp-pick .plp-it:hover,.plp-pick .plp-it.sel{background:var(--comfy-input-bg,#3a3a55);}
    .plp-pick .plp-empty{padding:10px 14px;opacity:.6;}`;
  document.head.appendChild(s);
}

let PLP_PICKER = null;
function closeLoraPicker() {
  if (PLP_PICKER) { PLP_PICKER.remove(); PLP_PICKER = null; }
  document.removeEventListener("mousedown", onPickerOutside, true);
  document.removeEventListener("keydown", onPickerKey, true);
}
function onPickerOutside(e) {
  if (PLP_PICKER && !PLP_PICKER.contains(e.target)) closeLoraPicker();
}
function onPickerKey(e) { if (e.key === "Escape") closeLoraPicker(); }

function openLoraPicker(anchor, current, onPick) {
  closeLoraPicker();
  ensurePickerStyle();
  const pop = document.createElement("div");
  pop.className = "plp-pick";
  const search = document.createElement("input");
  search.placeholder = "Search LoRA…";
  const list = document.createElement("div");
  list.className = "plp-list";
  pop.append(search, list);
  document.body.appendChild(pop);
  PLP_PICKER = pop;

  const r = anchor.getBoundingClientRect();
  const w = Math.max(r.width, 280);
  pop.style.left = Math.min(r.left, window.innerWidth - w - 8) + "px";
  pop.style.top = r.bottom + 2 + "px";
  pop.style.width = w + "px";

  function build(filter) {
    list.innerHTML = "";
    const groups = groupLorasByFolder(LORA_LIST || [], filter);
    if (!groups.length) {
      const e = document.createElement("div");
      e.className = "plp-empty"; e.textContent = "No matches";
      list.appendChild(e); return;
    }
    for (const g of groups) {
      const h = document.createElement("div");
      h.className = "plp-grp"; h.textContent = "📁 " + g.dir;
      list.appendChild(h);
      for (const it of g.items) {
        const row = document.createElement("div");
        row.className = "plp-it" + (it.name === current ? " sel" : "");
        row.textContent = it.base;
        row.title = it.name;
        row.onclick = () => { onPick(it.name); closeLoraPicker(); };
        list.appendChild(row);
      }
    }
  }
  search.oninput = () => build(search.value.trim());
  build("");
  setTimeout(() => search.focus(), 0);
  setTimeout(() => {
    document.addEventListener("mousedown", onPickerOutside, true);
    document.addEventListener("keydown", onPickerKey, true);
  }, 0);
}

function parseCfg(s) {
  if (!s || typeof s !== "string") return { ...DEFAULT };
  try {
    let v = JSON.parse(s);
    if (typeof v === "string") v = JSON.parse(v);
    if (Array.isArray(v)) return { mode: "single", loras: v };
    if (v && typeof v === "object")
      return { mode: v.mode || "single", loras: Array.isArray(v.loras) ? v.loras : [] };
  } catch (e) {}
  return { ...DEFAULT };
}

function findDataWidget(node) {
  return node?.widgets?.find((w) => w.name === "loras_data");
}

// Resolve the PowerLoraPlus node feeding our lora_config input, if any.
function getMaster(node) {
  const input = node.inputs?.find((i) => i.name === "lora_config");
  if (!input || input.link == null) return null;
  const link = app.graph.links[input.link];
  if (!link) return null;
  const src = app.graph.getNodeById(link.origin_id);
  if (!src || src.comfyClass !== "PowerLoraPlus") return null;
  return src;
}

app.registerExtension({
  name: "comfyui.power.lora.plus",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "PowerLoraPlus") return;

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated?.apply(this, arguments);
      const node = this;

      // hide the data widget — it's the JSON store, edited via the DOM UI
      const dataW = findDataWidget(node);
      if (dataW) {
        dataW.type = "hidden";
        dataW.computeSize = () => [0, -4];
      }

      const root = document.createElement("div");
      root.className = "plp-root";
      root.innerHTML = `
        <style>
          .plp-root{font:12px var(--font,sans-serif);color:var(--input-text,#ddd);
            display:flex;flex-direction:column;gap:4px;padding:4px 2px;box-sizing:border-box;}
          .plp-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;}
          .plp-bar b{font-size:11px;opacity:.8;letter-spacing:.04em;}
          .plp-btn{background:var(--comfy-input-bg,#222);border:1px solid #444;color:inherit;
            border-radius:5px;padding:3px 8px;cursor:pointer;font-size:11px;}
          .plp-btn:hover{border-color:#777;}
          .plp-rows{display:flex;flex-direction:column;gap:3px;}
          .plp-row{display:flex;align-items:center;gap:5px;}
          .plp-lora{flex:1;min-width:0;background:var(--comfy-input-bg,#222);color:inherit;
            border:1px solid #444;border-radius:4px;padding:0 6px;height:22px;line-height:22px;
            overflow:hidden;white-space:nowrap;text-overflow:ellipsis;cursor:pointer;box-sizing:border-box;}
          .plp-lora:hover{border-color:#777;}
          .plp-row input[type=number]{width:50px;background:var(--comfy-input-bg,#222);
            color:inherit;border:1px solid #444;border-radius:4px;padding:2px 3px;height:22px;}
          .plp-x{cursor:pointer;opacity:.6;border:none;background:none;color:inherit;font-size:14px;}
          .plp-x:hover{opacity:1;color:#e66;}
          .plp-driven{font-size:10px;color:#7bd;opacity:.9;}
          .plp-root.driven .plp-rows{opacity:.6;pointer-events:none;}
          .plp-root.driven .plp-add,.plp-root.driven .plp-mode{display:none;}
        </style>
        <div class="plp-bar"><b>LoRAs</b>
          <button class="plp-btn plp-mode" type="button"></button></div>
        <div class="plp-driven" style="display:none"></div>
        <div class="plp-rows"></div>
        <button class="plp-btn plp-add" type="button">+ Add LoRA</button>`;

      const elRows = root.querySelector(".plp-rows");
      const elMode = root.querySelector(".plp-mode");
      const elAdd = root.querySelector(".plp-add");
      const elDriven = root.querySelector(".plp-driven");

      const getOwn = () => parseCfg(dataW?.value);
      const setOwn = (cfg) => {
        if (dataW) dataW.value = JSON.stringify(cfg);
        app.graph.setDirtyCanvas(true, true);
      };

      const widget = node.addDOMWidget("plp_ui", "div", root, { serialize: false });
      let lastRenderKey = "";

      function rowEl(row, idx, cfg, editable) {
        const el = document.createElement("div");
        el.className = "plp-row";

        const on = document.createElement("input");
        on.type = "checkbox";
        on.checked = row.on !== false;
        on.disabled = !editable;
        on.onchange = () => { cfg.loras[idx].on = on.checked; setOwn(cfg); };

        const lora = document.createElement("div");
        lora.className = "plp-lora";
        lora.textContent = row.lora || "(click to choose LoRA)";
        lora.title = row.lora || "click to choose LoRA";
        if (editable)
          lora.onclick = () =>
            openLoraPicker(lora, row.lora, (picked) => {
              cfg.loras[idx].lora = picked;
              setOwn(cfg);
              render();
            });

        const s1 = document.createElement("input");
        s1.type = "number"; s1.step = "0.05"; s1.value = row.strength ?? 1.0;
        s1.title = "model strength (left)"; s1.disabled = !editable;
        s1.onchange = () => { cfg.loras[idx].strength = parseFloat(s1.value) || 0; setOwn(cfg); };

        el.append(on, lora, s1);

        if (cfg.mode === "separate") {
          const s2 = document.createElement("input");
          s2.type = "number"; s2.step = "0.05";
          s2.value = row.strengthTwo ?? row.strength ?? 1.0;
          s2.title = "clip strength (right)"; s2.disabled = !editable;
          s2.onchange = () => { cfg.loras[idx].strengthTwo = parseFloat(s2.value) || 0; setOwn(cfg); };
          el.append(s2);
        }

        const x = document.createElement("button");
        x.className = "plp-x"; x.textContent = "✕"; x.type = "button";
        x.disabled = !editable;
        x.onclick = () => { cfg.loras.splice(idx, 1); setOwn(cfg); render(); };
        el.append(x);
        return el;
      }

      function render() {
        const master = getMaster(node);
        const driven = !!master;
        const cfg = driven ? parseCfg(findDataWidget(master)?.value) : getOwn();

        root.classList.toggle("driven", driven);
        elDriven.style.display = driven ? "" : "none";
        if (driven) elDriven.textContent = `▮ driven by input (node #${master.id})`;

        elMode.textContent = cfg.mode === "separate" ? "Strengths: separate" : "Strengths: single";

        elRows.innerHTML = "";
        cfg.loras.forEach((row, i) => elRows.appendChild(rowEl(row, i, cfg, !driven)));

        const h = 30 + 4 + cfg.loras.length * 25 + 30 + 12 + (driven ? 16 : 0);
        widget.computeSize = (w) => [w, h];
        node.setSize([Math.max(node.size[0], 300), node.computeSize()[1]]);
        app.graph.setDirtyCanvas(true, true);
      }

      elMode.onclick = () => {
        const cfg = getOwn();
        cfg.mode = cfg.mode === "separate" ? "single" : "separate";
        if (cfg.mode === "single") cfg.loras.forEach((r) => (r.strengthTwo = null));
        setOwn(cfg); render();
      };
      elAdd.onclick = () => {
        const cfg = getOwn();
        cfg.loras.push({ on: true, lora: (LORA_LIST || [])[0] || "", strength: 1.0, strengthTwo: null });
        setOwn(cfg); render();
      };

      // live-mirror: re-render when the master's data (or our link) changes
      const onDraw = node.onDrawForeground;
      node.onDrawForeground = function () {
        const master = getMaster(node);
        const key = master ? `M${master.id}:${findDataWidget(master)?.value}` : `O:${dataW?.value}`;
        if (key !== lastRenderKey) { lastRenderKey = key; render(); }
        return onDraw?.apply(this, arguments);
      };

      loadLoraList().then(render);
      return r;
    };
  },
});
