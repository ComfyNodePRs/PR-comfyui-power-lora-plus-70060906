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
          .plp-row select{flex:1;min-width:0;background:var(--comfy-input-bg,#222);
            color:inherit;border:1px solid #444;border-radius:4px;padding:2px 4px;height:22px;}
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

        const sel = document.createElement("select");
        const names = LORA_LIST || [];
        const opts = names.includes(row.lora) ? names : [row.lora, ...names];
        for (const n of opts) {
          const o = document.createElement("option");
          o.value = n; o.textContent = n; if (n === row.lora) o.selected = true;
          sel.appendChild(o);
        }
        sel.disabled = !editable;
        sel.onchange = () => { cfg.loras[idx].lora = sel.value; setOwn(cfg); };

        const s1 = document.createElement("input");
        s1.type = "number"; s1.step = "0.05"; s1.value = row.strength ?? 1.0;
        s1.title = "model strength"; s1.disabled = !editable;
        s1.onchange = () => { cfg.loras[idx].strength = parseFloat(s1.value) || 0; setOwn(cfg); };

        el.append(on, sel, s1);

        if (cfg.mode === "separate") {
          const s2 = document.createElement("input");
          s2.type = "number"; s2.step = "0.05";
          s2.value = row.strengthTwo ?? row.strength ?? 1.0;
          s2.title = "clip strength"; s2.disabled = !editable;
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
