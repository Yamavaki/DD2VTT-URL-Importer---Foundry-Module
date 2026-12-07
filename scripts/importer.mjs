import { normalizeUrl, imageUrlCandidates, driveId, computeGrid, convertFloor, summarize, parseFrameName, floorOf } from "./uvtt.mjs";
import {
  MODULE_ID, registerSettings, Library, getStyle, saveStyle, getSetting, pickVariant,
  resolveSound, animationChoices, doorSoundChoices, installNoGapPatch
} from "./library.mjs";
import { ArtPicker, DoorStyleTool } from "./gallery.mjs";
import { SceneLightsTool } from "./lights.mjs";
import { FloorsManager, installLevelHUD, globalLightData } from "./floors.mjs";
import { installUpperFade, debugUpperFade } from "./upperfade.mjs";
import { installTokenLevelFix } from "./tokenlevel.mjs";
import { sightLists, levelsByHeight, levelIdsOf } from "./levels.mjs";
import { isAtlasFile, readAtlasFile, uploadAtlasImages, atlasFloorFiles, createAtlasStairs, atlasScenes, tagAtlas, isAtlasDoc, floorSoundsData, soundCounts, SOUND_KINDS, defaultSoundPath } from "./atlas.mjs";

const escHTML = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * Medida padrão pelo sistema do mundo.
 * - Nauren: 1 quadrado = 1 m, andar de 3 m.
 * - D&D 5e: 1 quadrado = 5 pés, andar de 10 pés; com "unidades métricas" do dnd5e ligadas, 1,5 m e andar de 3 m.
 * - Outros sistemas: a grade padrão do sistema (system.json → grid).
 */
export function systemDefaults() {
  const id = game.system?.id;
  if (id === "dnd5e") {
    let metric = false;
    try { metric = !!game.settings.get("dnd5e", "metricLengthUnits"); } catch (e) { /* configuração ausente */ }
    return metric ? { gridDistance: 1.5, gridUnits: "m", floorHeight: 3, family: "dnd5e" } : { gridDistance: 5, gridUnits: "ft", floorHeight: 10, family: "dnd5e" };
  }
  const g = game.system?.grid;
  if (id && !String(id).startsWith("nauren") && g?.distance) return { gridDistance: g.distance, gridUnits: g.units || "", floorHeight: g.units === "ft" ? 10 : 3, family: id };
  return { gridDistance: 1, gridUnits: "m", floorHeight: 3, family: "nauren" };
}
/** Família do sistema para o qual o Atlas exportou ("nauren", "dnd5e"); arquivos antigos não dizem (eram do Nauren). */
const fileFamily = (s) => !s ? "nauren" : String(s).startsWith("dnd5e") ? "dnd5e" : String(s);

const DEFAULTS = {
  get gridDistance() { return systemDefaults().gridDistance; },
  get gridUnits() { return systemDefaults().gridUnits; },
  get floorHeight() { return systemDefaults().floorHeight; },
  lightsVisionOnly: true, lightAlpha: 0, lightExtra: 0, lightAnimate: true,
  mergeDoors: true, frameInset: true, windowMode: "gm", lightWalls: "see",
  seeBelow: true, seeAbove: true, globalLight: false
};

/** Tenta abrir uma URL de imagem (não exige CORS). */
function tryImage(url, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(() => { img.src = ""; reject(new Error("tempo esgotado")); }, timeoutMs);
    img.onload = () => { clearTimeout(timer); resolve({ w: img.naturalWidth, h: img.naturalHeight, url }); };
    img.onerror = () => { clearTimeout(timer); reject(new Error("falhou")); };
    img.src = url;
  });
}

/**
 * Carrega a imagem para descobrir o tamanho real. Para links do Google Drive tenta os vários
 * endereços do Drive em sequência e devolve o que funcionou ({ w, h, url }).
 */
async function loadImageSize(raw) {
  for (const url of imageUrlCandidates(raw)) {
    try { return await tryImage(url); } catch { /* tenta o próximo */ }
  }
  if (driveId(raw)) {
    throw new Error("O Google Drive não entregou a imagem. Confira se o compartilhamento está em "
      + "\"Qualquer pessoa com o link\" (não \"Restrito\"). Imagens muito grandes o Drive às vezes não entrega: "
      + "nesse caso use o botão de pasta ao lado da URL para enviar a imagem para o próprio Foundry/Forge.");
  }
  throw new Error(`Não foi possível carregar a imagem: ${normalizeUrl(raw)}`);
}

const baseName = (name) => name.replace(/\.(dd2vtt|uvtt|json)$/i, "");

function toggleHTML(name, checked, label, hint = "") {
  return `
  <label class="ddi-toggle">
    <span class="ddi-toggle-text"><span class="ddi-toggle-label">${label}</span>${hint ? `<span class="ddi-hint">${hint}</span>` : ""}</span>
    <span class="ddi-switch"><input type="checkbox" name="${name}" ${checked ? "checked" : ""}><span class="ddi-switch-track"></span></span>
  </label>`;
}

function floorCardHTML(index, floorHeight = DEFAULTS.floorHeight) {
  return `
  <article class="ddi-floor">
    <header class="ddi-floor-head">
      <span class="ddi-floor-badge">${index + 1}</span>
      <input class="ddi-floor-name" type="text" name="floorName" placeholder="Andar ${index + 1}" aria-label="Nome do andar">
      <label class="ddi-pill" title="Andar que abre primeiro">
        <input type="radio" name="start" value="${index}" ${index === 0 ? "checked" : ""}><span>Inicial</span>
      </label>
      <button type="button" class="ddi-icon-btn" data-action="removeFloor" data-tooltip="Remover andar" aria-label="Remover andar">
        <i class="fa-solid fa-trash-can"></i>
      </button>
    </header>

    <label class="ddi-drop">
      <input type="file" name="file" accept=".dd2vtt,.uvtt,.json,.atlasvtt" multiple>
      <i class="fa-solid fa-file-import ddi-drop-icon"></i>
      <span class="ddi-drop-text">
        <span class="ddi-drop-title">Escolher arquivo .dd2vtt ou .atlasvtt</span>
        <span class="ddi-drop-sub">ou arraste aqui (pode escolher todos os andares de uma vez)</span>
      </span>
    </label>
    <div class="ddi-chips" hidden></div>

    <div class="ddi-row">
      <label class="ddi-field ddi-grow">
        <span class="ddi-label">URL da imagem</span>
        <span class="ddi-url-line">
          <span class="ddi-input-icon"><i class="fa-solid fa-link"></i>
            <input type="text" name="url" placeholder="https://i.imgur.com/....png" autocomplete="off"></span>
          <button type="button" class="ddi-pick-image" data-action="pickImage" data-tooltip="Escolher ou enviar a imagem para o Foundry (Forge: Biblioteca de Assets)"><i class="fa-solid fa-folder-open"></i></button>
        </span>
      </label>
      <label class="ddi-field ddi-narrow">
        <span class="ddi-label">Elevação</span>
        <span class="ddi-suffix"><input type="number" name="bottom" value="${index * floorHeight}" step="any"><em data-unit>${escHTML(DEFAULTS.gridUnits || "m")}</em></span>
      </label>
    </div>
    <div class="ddi-url-preview" hidden>
      <img alt="Prévia da imagem deste andar" loading="lazy">
      <span class="ddi-hint"></span>
    </div>
    <div class="ddi-floor-sight ddi-multi-only">
      <span class="ddi-label">Este andar vê</span>
      <label class="ddf-check" data-tooltip="Os andares de baixo aparecem embaixo, vistos daqui"><input type="checkbox" name="floorSeeBelow" checked><span><i class="fa-solid fa-arrow-down"></i> os de baixo</span></label>
      <label class="ddf-check" data-tooltip="Os andares de cima aparecem por cima, em fade (somem quando o token passa embaixo)"><input type="checkbox" name="floorSeeAbove" checked><span><i class="fa-solid fa-arrow-up"></i> os de cima (fade)</span></label>
    </div>
  </article>`;
}

function optionsHTML(choices, selected) {
  return choices.map((c) => `<option value="${c.key}" ${c.key === selected ? "selected" : ""}>${escHTML(c.label)}</option>`).join("");
}

function soundOptionsHTML(selected) {
  return `<option value="auto" ${selected === "auto" ? "selected" : ""}>Automático pelo material</option>
    <option value="none" ${selected === "none" ? "selected" : ""}>Sem som</option>
    ${optionsHTML(doorSoundChoices(), selected)}`;
}

function openSideHTML(name, value = "out") {
  const opt = (v, label, icon) => `<label><input type="radio" name="${name}" value="${v}" ${value === v ? "checked" : ""}><span><i class="fa-solid ${icon}" aria-hidden="true"></i> ${label}</span></label>`;
  return `<div class="ddi-field"><span class="ddi-label">Abrir para</span>
    <div class="ddst-seg" role="radiogroup" aria-label="Lado para onde abre">
      ${opt("out", "Fora", "fa-arrow-right-from-bracket")}${opt("in", "Dentro", "fa-arrow-right-to-bracket")}${opt("keep", "Como veio", "fa-equals")}
    </div></div>`;
}

function artCardHTML(kind) {
  return `
  <div class="ddi-art is-empty" data-kind="${kind}">
    <span class="ddi-art-thumb"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i></span>
    <span class="ddi-art-text">
      <span class="ddi-art-title">Carregando…</span>
      <span class="ddi-art-sub"></span>
    </span>
    <button type="button" class="ddg-ghost ddi-art-clear" data-action="clearArt" data-kind="${kind}" aria-label="Remover arte" data-tooltip="Sem arte" hidden>
      <i class="fa-solid fa-xmark"></i></button>
    <button type="button" class="ddi-art-pick" data-action="pickArt" data-kind="${kind}" aria-label="Escolher arte de ${kind === "window" ? "janela" : "porta"}">
      <i class="fa-solid fa-images"></i> Escolher</button>
  </div>`;
}

/** Monta a função que põe arte, animação e som em cada porta/janela importada. */
/** Escolhe a folha que combina com a moldura (mesmo material e cor; prefere a variante da arte padrão). */
function artForFrame(frameName, kind, list, base, vary) {
  const f = parseFrameName(frameName);
  if (!f) return null;
  let pool = list.filter((e) => e.openable && e.material === f.material && e.color === f.color);
  if (!pool.length) return null;
  const sameRust = pool.filter((e) => e.rusty === f.rusty);
  if (sameRust.length) pool = sameRust;
  if (vary) return pool[Math.floor(Math.random() * pool.length)];
  return pool.find((e) => base && e.letter === base.letter && e.sub === base.sub) ?? pool.find((e) => e.letter === "A") ?? pool[0];
}

async function makeDecorator(input) {
  const lists = {};
  for (const kind of ["door", "window"]) {
    try { lists[kind] = await Library.load(kind); } catch { lists[kind] = []; }
  }
  return (wall, info) => {
    const style = info.kind === "window" ? input.windowStyle : input.doorStyle;
    // Som: o escolhido na porta do Atlas; senão o do importador, pelo material da porta (Atlas) ou da moldura.
    const material = info.material ?? parseFrameName(info.frame)?.material ?? null;
    const atlasSound = () => {
      if (info.sound != null) { wall.doorSound = info.sound; return; }
      const s = resolveSound(style?.sound, material ?? "wood");
      if (s) wall.doorSound = s;
    };
    // Porta do Atlas com a folha pintada na imagem: fica uma porta comum, sem arte animada por cima.
    if (info.frameOnly === false) { atlasSound(); return; }
    const base = style?.art;
    if (!base) { if (info.sound != null || info.material) atlasSound(); return; }
    let entry = style.vary ? pickVariant(base, lists[info.kind] ?? []) : base;
    // Arquivo do mod: a folha acompanha a moldura usada no Dungeondraft (mesmo material e cor).
    if (input.artByFrame && info.frame) {
      const byFrame = artForFrame(info.frame, info.kind, lists[info.kind] ?? [], base, style.vary);
      if (byFrame) { entry = byFrame; info.byFrame = true; }
    }
    wall.animation = { type: style.type || "swing", texture: entry.path, double: !!info.double, duration: 500 };
    const sound = info.sound != null ? info.sound : resolveSound(style.sound, entry.material);
    if (sound) wall.doorSound = sound;
    wall.flags = { ...(wall.flags ?? {}), [MODULE_ID]: { kind: info.kind, art: entry.file,
      ...(info.kind === "window" ? { noGap: !!input.windowStyle?.noGap } : {}) } };
  };
}

class DD2VTTImporter extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-app`,
    tag: "form",
    classes: [MODULE_ID],
    window: { title: "Importar mapa do Dungeondraft", icon: "fa-solid fa-map-location-dot", resizable: true },
    position: { width: 600, height: "auto" },
    form: { handler: DD2VTTImporter.#onSubmit, closeOnSubmit: false },
    actions: {
      addFloor: DD2VTTImporter.#onAddFloor,
      removeFloor: DD2VTTImporter.#onRemoveFloor,
      reverseFloors: DD2VTTImporter.#onReverseFloors,
      pickArt: DD2VTTImporter.#onPickArt,
      pickImage: DD2VTTImporter.#onPickImage,
      clearArt: DD2VTTImporter.#onClearArt
    }
  };

  async _renderHTML() {
    const d = DEFAULTS;
    const doorStyle = getStyle("door");
    const windowStyle = getStyle("window");
    return `
    <div class="ddi-body">
      <section class="ddi-card">
        <h3 class="ddi-card-title"><i class="fa-solid fa-map"></i> Cena</h3>
        <label class="ddi-field">
          <span class="ddi-label">Nome</span>
          <input type="text" name="sceneName" placeholder="Usa o nome do primeiro arquivo">
        </label>
        <div class="ddi-row">
          <label class="ddi-field">
            <span class="ddi-label">Cada quadrado vale</span>
            <span class="ddi-pair">
              <input type="number" name="gridDistance" value="${d.gridDistance}" step="any" min="0">
              <input type="text" name="gridUnits" value="${d.gridUnits}" aria-label="Unidade">
            </span>
          </label>
          <label class="ddi-field">
            <span class="ddi-label">Altura de cada andar</span>
            <span class="ddi-suffix"><input type="number" name="floorHeight" value="${d.floorHeight}" step="any" min="0"><em data-unit>${escHTML(d.gridUnits || "m")}</em></span>
          </label>
        </div>
      </section>

      <section class="ddi-card ddi-atlas-card" hidden>
        <h3 class="ddi-card-title"><i class="fa-solid fa-map"></i> Mapa do Atlas</h3>
        <label class="ddi-field">
          <span class="ddi-label">Onde importar</span>
          <select name="atlasTarget"><option value="">Criar uma cena nova</option></select>
          <span class="ddi-hint">Atualizar troca as imagens, paredes, portas, janelas, luzes, sons e escadas que vieram do Atlas. Tokens, notas, desenhos, tiles e as configurações da cena ficam como estão.</span>
        </label>
        <div data-atlas-update hidden>
          ${toggleHTML("atlasKeepDoors", true, "Manter o estado das portas", "Portas que não mudaram de lugar continuam abertas, fechadas ou trancadas como estão na cena.")}
        </div>
        ${toggleHTML("atlasStairs", true, "Criar as escadas", "Regiões que levam o token ao outro andar.")}
        <span class="ddi-label">Sons ambiente</span>
        ${toggleHTML("atlasSoundFire", true, "Fogo", "Tochas, lareiras e fogueiras.")}
        ${toggleHTML("atlasSoundWater", true, "Água", "Rios, lagos e fontes.")}
        ${toggleHTML("atlasSoundWind", true, "Vento", "Área aberta do térreo.")}
        <label class="ddi-field ddi-slider">
          <span class="ddi-label">Volume dos sons <output>0.50</output></span>
          <input type="range" name="atlasSoundVolume" min="0" max="1" step="0.05" value="0.5">
        </label>
        <span class="ddi-hint">Os arquivos de som ficam nas configurações do módulo (dá para trocar pelos seus). Depois de criados, são sons ambiente comuns: dá para mover, apagar ou mudar o alcance.</span>
      </section>

      <section class="ddi-card">
        <h3 class="ddi-card-title"><i class="fa-solid fa-lightbulb"></i> Luzes</h3>
        ${toggleHTML("globalLight", d.globalLight, "Iluminação global",
          "Ilumina a cena toda, em todos os andares. Dá para trocar depois em “Andares”.")}
        ${toggleHTML("lightsVisionOnly", d.lightsVisionOnly, "Só para visão",
          "Revela a área sem clarear a imagem. Use em mapas que já vêm com luz pintada.")}
        ${toggleHTML("lightAnimate", d.lightAnimate, "Animar as luzes",
          "Tocha, vela, fadas… como marcado no Atlas. Mapas do Dungeondraft não trazem animação.")}
        <label class="ddi-field ddi-slider" data-requires-color>
          <span class="ddi-label">Intensidade da cor <output>${d.lightAlpha.toFixed(2)}</output></span>
          <input type="range" name="lightAlpha" min="0" max="1" step="0.05" value="${d.lightAlpha}">
        </label>
        <label class="ddi-field">
          <span class="ddi-label">Alcance extra da luz fraca</span>
          <span class="ddi-suffix"><input type="number" name="lightExtra" value="${d.lightExtra}" step="0.5" min="-20" max="50"><em data-unit>${escHTML(d.gridUnits || "m")}</em></span>
          <span class="ddi-hint">Soma em todas as luzes (a forte acompanha). Depois dá para ajustar em “Luzes da cena”.</span>
        </label>
        <label class="ddi-field">
          <span class="ddi-label">Paredes com “Allow Light”</span>
          <select name="lightWalls">${optionsHTML([
            { key: "see", label: "Luz e visão passam, ninguém atravessa" },
            { key: "light", label: "Só a luz passa" },
            { key: "wall", label: "Parede comum" }
          ], d.lightWalls)}</select>
          <span class="ddi-hint">Para varandas, grades e parapeitos. Só funciona com arquivos do mod “Exportar para Foundry (Nauren)”.</span>
        </label>
      </section>

      <section class="ddi-card">
        <h3 class="ddi-card-title"><i class="fa-solid fa-door-closed"></i> Portas e janelas</h3>
        ${toggleHTML("frameInset", d.frameInset, "Encaixar na moldura",
          "A porta fica só na abertura entre os postes da moldura; os postes viram parede.")}
        ${toggleHTML("mergeDoors", d.mergeDoors, "Juntar portas sobrepostas",
          "Duas portas exportadas no mesmo lugar viram uma só.")}

        <div class="ddi-sub">
          <h4 class="ddi-sub-title"><i class="fa-solid fa-door-open"></i> Portas</h4>
          ${artCardHTML("door")}
          <div class="ddi-row">
            <label class="ddi-field"><span class="ddi-label">Animação</span>
              <select name="doorType">${optionsHTML(animationChoices(), doorStyle.type)}</select></label>
            <label class="ddi-field"><span class="ddi-label">Som</span>
              <select name="doorSound">${soundOptionsHTML(doorStyle.sound)}</select></label>
          </div>
          ${toggleHTML("doorVary", doorStyle.vary, "Variar arte", "Sorteia variantes da mesma cor para as portas não ficarem iguais.")}
          ${toggleHTML("artByFrame", doorStyle.byFrame !== false, "Arte pela moldura",
            "Com arquivos do mod do Dungeondraft: cada porta e janela recebe a folha do mesmo material e cor da moldura usada.")}
          ${openSideHTML("doorOpenSide", doorStyle.openSide)}
        </div>

        <div class="ddi-sub">
          <h4 class="ddi-sub-title"><i class="fa-solid fa-window-maximize"></i> Janelas <span class="ddi-hint">(portais com “Allow Light”)</span></h4>
          <label class="ddi-field"><span class="ddi-label">Como importar</span>
            <select name="windowMode">
              <option value="open" ${windowStyle.mode === "open" ? "selected" : ""}>Com arte — jogadores podem abrir</option>
              <option value="gm" ${windowStyle.mode === "gm" ? "selected" : ""}>Com arte — só o mestre abre</option>
              <option value="static" ${windowStyle.mode === "static" ? "selected" : ""}>Estática — sem arte, não abre</option>
              <option value="door" ${windowStyle.mode === "door" ? "selected" : ""}>Como porta comum</option>
              <option value="ignore" ${windowStyle.mode === "ignore" ? "selected" : ""}>Não importar</option>
            </select></label>
          <div class="ddi-window-art">
            ${artCardHTML("window")}
            <div class="ddi-row">
              <label class="ddi-field"><span class="ddi-label">Animação</span>
                <select name="windowType">${optionsHTML(animationChoices(), windowStyle.type)}</select></label>
              <label class="ddi-field"><span class="ddi-label">Som</span>
                <select name="windowSound">${soundOptionsHTML(windowStyle.sound)}</select></label>
            </div>
            ${toggleHTML("windowStartOpen", windowStyle.startOpen === true, "Começar abertas", "Todas as janelas já entram na cena abertas.")}
            ${toggleHTML("windowNoGap", windowStyle.noGap !== false, "Sem vão no meio",
              "Janela dupla fecha certinho no centro. Desligue se o batente tiver um montante no meio.")}
            ${openSideHTML("windowOpenSide", windowStyle.openSide)}
          </div>
          <p class="ddi-hint">Fechada, a janela deixa ver e passar luz, mas não deixa passar. 2 quadrados ou mais viram janela dupla.</p>
        </div>
      </section>

      <section class="ddi-card">
        <div class="ddi-card-head">
          <h3 class="ddi-card-title"><i class="fa-solid fa-layer-group"></i> Andares</h3>
          <span class="ddi-hint">Um export do Dungeondraft por andar</span>
        </div>
        <div class="ddi-multi-only">
          ${toggleHTML("seeBelow", d.seeBelow, "Andares de cima veem os de baixo", "Para varandas, mezaninos, vãos e pátios abertos.")}
          ${toggleHTML("seeAbove", d.seeAbove, "Andares de baixo veem os de cima, em fade",
            "O andar de cima aparece por cima (telhado, sacada) e some quando o token passa embaixo. A imagem do andar de cima precisa ter fundo transparente fora da construção.")}
          <p class="ddi-hint">Andares de 3 m: um token, tile, luz ou efeito em 3 m fica no 2º andar, em 6 m no 3º, e assim por diante. Dá para ajustar quem vê quem por andar no cartão de cada um e depois em “Andares”.</p>
        </div>
        <div class="ddi-floors">${floorCardHTML(0)}</div>
        <div class="ddi-floor-actions">
          <button type="button" class="ddi-add" data-action="addFloor"><i class="fa-solid fa-plus"></i> Adicionar andar</button>
          <button type="button" class="ddi-add ddi-multi-only" data-action="reverseFloors" data-tooltip="O 1º cartão vira o andar de baixo (térreo). Use se os andares vieram invertidos."><i class="fa-solid fa-arrow-down-up-across-line"></i> Inverter ordem</button>
        </div>
      </section>
    </div>
    <footer class="ddi-footer">
      <span class="ddi-hint">A imagem pode estar em qualquer resolução; a grade se ajusta sozinha.</span>
      <button type="submit" class="ddi-primary"><i class="fa-solid fa-file-import"></i> Importar cena</button>
    </footer>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const form = this.element;
    form.addEventListener("input", (ev) => {
      const t = ev.target;
      if (t.name === "bottom") t.dataset.edited = "1";
      if (t.name === "lightAlpha" || t.name === "atlasSoundVolume") t.closest(".ddi-slider").querySelector("output").textContent = Number(t.value).toFixed(2);
      if (t.name === "gridUnits") form.querySelectorAll("[data-unit]").forEach((e) => (e.textContent = t.value || "m"));
    });
    form.addEventListener("change", (ev) => {
      const t = ev.target;
      if (t.name === "floorHeight") this.#refreshBottoms();
      if (t.name === "lightsVisionOnly") this.#refreshLights();
      if (t.name === "seeBelow" || t.name === "seeAbove") {
        const per = t.name === "seeBelow" ? "floorSeeBelow" : "floorSeeAbove";
        form.querySelectorAll(`.ddi-floor input[name="${per}"]`).forEach((c) => (c.checked = t.checked));
      }
      if (t.name === "file") this.#onFileChosen(t);
      if (t.name === "url") this.#refreshPreview(t.closest(".ddi-floor"));
    });
    // Arrastar o arquivo direto no cartão do andar.
    form.addEventListener("dragover", (ev) => {
      const drop = ev.target.closest?.(".ddi-drop");
      if (!drop) return;
      ev.preventDefault();
      drop.classList.add("is-over");
    });
    form.addEventListener("dragleave", (ev) => ev.target.closest?.(".ddi-drop")?.classList.remove("is-over"));
    form.addEventListener("drop", (ev) => {
      const drop = ev.target.closest?.(".ddi-drop");
      if (!drop || !ev.dataTransfer?.files?.length) return;
      ev.preventDefault();
      drop.classList.remove("is-over");
      const input = drop.querySelector('input[type="file"]');
      input.files = ev.dataTransfer.files;
      this.#onFileChosen(input);
    });
    this.#refreshLights();
    this.#refreshFloors();
    this.#refreshWindowMode();
    form.addEventListener("change", (ev) => { if (ev.target.name === "windowMode") this.#refreshWindowMode(); });
    for (const kind of ["door", "window"]) this.#loadArtCard(kind);
  }

  /** Arte escolhida para portas/janelas (entrada da biblioteca ou null). */
  art = { door: null, window: null };

  async #loadArtCard(kind) {
    const style = getStyle(kind);
    let entry = null;
    try { entry = await Library.find(kind, style.art); } catch (err) { console.warn(`${MODULE_ID} |`, err); }
    if (!entry && Library.folder(kind)) {
      try {
        const list = (await Library.load(kind)).filter((e) => e.openable);
        entry = list.find((e) => e.material === "wood" && e.color === "walnut") ?? list.find((e) => e.material === "wood") ?? list[0] ?? null;
      } catch { /* pasta ilegível: o cartão mostra o aviso */ }
    }
    this.#setArt(kind, entry);
  }

  #setArt(kind, entry) {
    this.art[kind] = entry;
    const card = this.element?.querySelector(`.ddi-art[data-kind="${kind}"]`);
    if (!card) return;
    const folder = Library.folder(kind);
    const thumb = card.querySelector(".ddi-art-thumb");
    const title = card.querySelector(".ddi-art-title");
    const sub = card.querySelector(".ddi-art-sub");
    const pick = card.querySelector('[data-action="pickArt"]');
    card.classList.toggle("is-empty", !entry);
    thumb.innerHTML = entry ? `<img src="${escHTML(entry.path)}" alt="">` : `<i class="fa-solid ${folder ? "fa-image" : "fa-folder-plus"}" aria-hidden="true"></i>`;
    title.textContent = entry ? entry.label : (folder ? "Sem arte" : "Pasta de artes não configurada");
    sub.textContent = entry ? entry.file : (folder ? (kind === "door" ? "Portas sem folha animada" : "Janelas sem folha animada") : "Clique em Escolher para apontar a pasta");
    pick.innerHTML = `<i class="fa-solid fa-images"></i> ${entry ? "Trocar" : "Escolher"}`;
    card.querySelector('[data-action="clearArt"]').hidden = !entry;
  }

  #refreshWindowMode() {
    const mode = this.element.elements.windowMode.value;
    const box = this.element.querySelector(".ddi-window-art");
    box.hidden = !(mode === "gm" || mode === "open");
    this.setPosition({ height: "auto" });
  }

  static async #onPickArt(event, target) {
    const kind = target.dataset.kind;
    const entry = await ArtPicker.pick({ kind, selected: this.art[kind]?.file ?? getStyle(kind).art });
    if (entry) this.#setArt(kind, entry);
  }

  /** Abre o seletor de arquivos do Foundry (na Forge, a Biblioteca de Assets) e põe o caminho na URL. */
  static #onPickImage(event, target) {
    const card = target.closest(".ddi-floor");
    const input = card?.querySelector('input[name="url"]');
    if (!input) return;
    const FP = [foundry.applications?.apps?.FilePicker?.implementation, foundry.applications?.apps?.FilePicker, globalThis.FilePicker]
      .find((c) => typeof c === "function");
    if (!FP) return ui.notifications.error("Seletor de arquivos do Foundry indisponível.");
    const picker = new FP({
      type: "image",
      current: input.value.trim(),
      callback: (path) => {
        input.value = path;
        this.#refreshPreview(card);
      }
    });
    picker.render(true);
  }

  static #onClearArt(event, target) {
    this.#setArt(target.dataset.kind, null);
  }

  get #floorHeight() {
    const v = Number(this.element.elements.floorHeight.value);
    return Number.isFinite(v) && v > 0 ? v : DEFAULTS.floorHeight;
  }

  /** Miniatura da imagem colada, para conferir que cada andar recebeu a imagem certa. */
  #refreshPreview(card) {
    const box = card?.querySelector(".ddi-url-preview");
    if (!box) return;
    const raw = card.querySelector('input[name="url"]').value.trim();
    const img = box.querySelector("img");
    const note = box.querySelector(".ddi-hint");
    if (!raw) { box.hidden = true; img.removeAttribute("src"); return; }
    box.hidden = false;
    note.textContent = "Carregando…";
    img.onload = null;
    img.onerror = null;
    const token = (this._previewToken = (this._previewToken ?? 0) + 1);
    loadImageSize(raw).then((r) => {
      if (token !== this._previewToken) return;
      img.src = r.url;
      note.textContent = `${r.w}×${r.h} px — confira se é a imagem deste andar.`;
    }).catch((err) => {
      if (token !== this._previewToken) return;
      img.removeAttribute("src");
      note.textContent = driveId(raw) ? err.message : "Não consegui abrir essa imagem (confira o link).";
    });
  }

  #refreshBottoms() {
    const h = this.#floorHeight;
    this.element.querySelectorAll(".ddi-floor").forEach((card, i) => {
      const input = card.querySelector('input[name="bottom"]');
      if (!input.dataset.edited) input.value = i * h;
    });
  }

  #refreshLights() {
    const on = this.element.elements.lightsVisionOnly.checked;
    const slider = this.element.querySelector("[data-requires-color]");
    slider.classList.toggle("is-disabled", on);
    slider.querySelector("input").disabled = on;
  }

  #refreshFloors() {
    const cards = [...this.element.querySelectorAll(".ddi-floor")];
    this.element.classList.toggle("ddi-multi", cards.length > 1);
    const unit = this.element.elements.gridUnits.value || "m";
    const el = this.element.elements;
    cards.forEach((card, i) => {
      if (!card.dataset.sightInit) {
        card.dataset.sightInit = "1";
        card.querySelector('input[name="floorSeeBelow"]').checked = el.seeBelow?.checked ?? DEFAULTS.seeBelow;
        card.querySelector('input[name="floorSeeAbove"]').checked = el.seeAbove?.checked ?? DEFAULTS.seeAbove;
      }
      card.querySelector(".ddi-floor-badge").textContent = i + 1;
      card.querySelector('input[name="start"]').value = i;
      card.querySelector('input[name="floorName"]').placeholder = card.dataset.fileName ?? `Andar ${i + 1}`;
      card.querySelector("[data-unit]").textContent = unit;
    });
    if (!this.element.querySelector('input[name="start"]:checked')) cards[0].querySelector('input[name="start"]').checked = true;
  }

  async #onFileChosen(input) {
    // Arquivo único do Atlas: todos os andares, imagens e escadas de uma vez.
    const one = input.files?.length === 1 ? input.files[0] : null;
    if (one && /\.atlasvtt$/i.test(one.name)) return this.#loadAtlas(one);
    // Outro tipo de arquivo: some o cartão do Atlas.
    this.atlas = null;
    const atlasCard = this.element.querySelector(".ddi-atlas-card");
    if (atlasCard) atlasCard.hidden = true;
    // Vários arquivos de uma vez (ex.: todos os andares exportados pelo mod): um cartão por andar.
    if ((input.files?.length ?? 0) > 1) return this.#distributeFiles([...input.files]);
    const card = input.closest(".ddi-floor");
    const file = input.files?.[0];
    const chips = card.querySelector(".ddi-chips");
    const title = card.querySelector(".ddi-drop-title");
    const sub = card.querySelector(".ddi-drop-sub");
    card.querySelector(".ddi-drop").classList.toggle("has-file", !!file);
    if (!file) return;
    title.textContent = file.name;
    card.dataset.fileName = baseName(file.name);
    this.#refreshFloors();
    const sceneName = this.element.elements.sceneName;
    try {
      const s = summarize(JSON.parse(await file.text()));
      // Arquivo do mod: o nome do andar vem do Dungeondraft e o da cena tira o sufixo do andar.
      if (s.level?.label) {
        card.dataset.fileName = s.level.label;
        this.#refreshFloors();
      }
      if (!sceneName.value && card === this.element.querySelector(".ddi-floor")) {
        let scene = baseName(file.name);
        if (s.level && s.level.count > 1) scene = scene.replace(/_\d+_[^_]+(?:_[^_]+)*$/, "");
        sceneName.placeholder = scene.replace(/[_-]?\d+$/, "") || sceneName.placeholder;
      }
      sub.textContent = "Clique para trocar";
      const chip = (icon, text, cls = "") => `<span class="ddi-chip ${cls}"><i class="fa-solid ${icon}"></i>${escHTML(text)}</span>`;
      chips.innerHTML = [
        s.fromMod ? chip("fa-wand-magic-sparkles", "do mod Nauren", "is-mod") : "",
        s.level ? chip("fa-layer-group", `andar ${(s.floor ?? s.level.index) + 1} de ${s.level.count}${s.floor === 0 ? " (térreo)" : ""}`) : "",
        chip("fa-border-all", `${s.size} quadrados`),
        chip("fa-door-closed", `${s.doors} porta${s.doors === 1 ? "" : "s"}`),
        chip("fa-window-maximize", `${s.windows} janela${s.windows === 1 ? "" : "s"}`),
        chip("fa-lightbulb", `${s.lights} luz${s.lights === 1 ? "" : "es"}`),
        s.lightWallsAll ? chip("fa-triangle-exclamation", "Allow Light em todas as paredes: vai como parede normal", "is-warn")
          : s.lightWalls ? chip("fa-sun", `${s.lightWalls} parede${s.lightWalls === 1 ? "" : "s"} com Allow Light`) : "",
        s.frames ? chip("fa-vector-square", `${s.frames} moldura${s.frames === 1 ? "" : "s"} identificada${s.frames === 1 ? "" : "s"}`) : "",
        s.merged ? chip("fa-object-group", `${s.merged} duplicada${s.merged === 1 ? "" : "s"} juntada${s.merged === 1 ? "" : "s"}`) : ""
      ].join("");
      chips.hidden = false;
      // Lembra qual imagem subir para este andar.
      const url = card.querySelector('input[name="url"]');
      if (s.imageFile && url && !url.value) url.placeholder = `URL de ${s.imageFile}`;
      card.dataset.levelIndex = s.level ? (s.floor ?? s.level.index) : "";
    } catch {
      sub.textContent = "Arquivo inválido: não parece ser .dd2vtt/.uvtt";
      chips.hidden = true;
    }
    this.setPosition({ height: "auto" });
  }

  /** Arquivo do Atlas: separa os andares em cartões, envia as imagens e preenche as URLs e as medidas. */
  async #loadAtlas(file) {
    let atlas;
    try { atlas = await readAtlasFile(file); } catch (err) { console.warn(`${MODULE_ID} | .atlasvtt`, err); atlas = null; }
    if (!isAtlasFile(atlas)) return ui.notifications.error("Este .atlasvtt não foi reconhecido. Exporte de novo pelo Atlas (Exportar → Foundry · arquivo único).");
    if (atlas.floors.length > 1 && (!game.release || game.release.generation < 14)) {
      return ui.notifications.error("Este mapa tem vários andares e precisa do Foundry V14 (Scene Levels).");
    }
    const el = this.element.elements;
    // Medida: a do arquivo quando ele foi exportado para o mesmo sistema deste mundo; senão a do sistema do mundo
    // (as artes da Forgotten Adventures são feitas para 5 pés por quadrado, então o mapa serve nos dois).
    const sys = systemDefaults();
    const known = sys.family === "nauren" || sys.family === "dnd5e";
    if (atlas.grid && (!known || fileFamily(atlas.system) === sys.family)) {
      if (atlas.grid.distance) el.gridDistance.value = atlas.grid.distance;
      if (atlas.grid.units) el.gridUnits.value = atlas.grid.units;
      if (atlas.grid.floorHeight) el.floorHeight.value = atlas.grid.floorHeight;
    } else {
      el.gridDistance.value = sys.gridDistance; el.gridUnits.value = sys.gridUnits; el.floorHeight.value = sys.floorHeight;
      if (atlas.grid?.distance && (atlas.grid.distance !== sys.gridDistance || (atlas.grid.units || "m") !== sys.gridUnits)) {
        ui.notifications.info(`O mapa foi exportado com ${atlas.grid.distance} ${atlas.grid.units || "m"} por quadrado; usando ${sys.gridDistance} ${sys.gridUnits} deste mundo. Dá para mudar em "Cada quadrado vale".`);
      }
    }
    el.gridUnits.dispatchEvent(new Event("input", { bubbles: true }));
    el.floorHeight.dispatchEvent(new Event("change", { bubbles: true }));
    if (!el.sceneName.value) el.sceneName.value = atlas.name || "";
    this.atlas = null;
    // Recomeça com um cartão só e deixa o distribuidor criar um por andar.
    const list = this.element.querySelector(".ddi-floors");
    while (list.children.length > 1) list.lastElementChild.remove();
    await this.#distributeFiles(atlasFloorFiles(atlas), { quiet: true });
    // Envia as imagens para o servidor e põe o caminho em cada cartão.
    const note = ui.notifications.info("Atlas: enviando as imagens dos andares para o Foundry…", { permanent: true });
    // Cartão do Atlas: cena para atualizar (se já foi importado antes), escadas e sons.
    const card = this.element.querySelector(".ddi-atlas-card");
    const scenes = atlasScenes(atlas);
    const sel = el.atlasTarget;
    sel.innerHTML = `<option value="">Criar uma cena nova</option>` + scenes.map((s) => `<option value="${s.id}">Atualizar a cena “${escHTML(s.name)}”</option>`).join("");
    if (scenes.length) sel.value = scenes[0].id;
    const refreshTarget = () => { card.querySelector("[data-atlas-update]").hidden = !sel.value; };
    sel.onchange = refreshTarget; refreshTarget();
    const counts = soundCounts(atlas);
    for (const [kind, name] of [["fire", "atlasSoundFire"], ["water", "atlasSoundWater"], ["wind", "atlasSoundWind"]]) {
      const box = el[name], row = box.closest(".ddi-toggle");
      box.disabled = !counts[kind]; box.checked = !!counts[kind];
      const hint = row.querySelector(".ddi-hint");
      if (hint) hint.textContent = counts[kind] ? `${counts[kind]} ponto(s) de som no mapa.` : "Nenhum no mapa (ou desligado na exportação do Atlas).";
    }
    el.atlasStairs.checked = !!(atlas.stairs?.length); el.atlasStairs.disabled = !atlas.stairs?.length;
    card.hidden = false;
    let paths;
    try { paths = await uploadAtlasImages(atlas, () => {}, { stamp: Date.now().toString(36) }); }
    catch (err) { ui.notifications.error(`Não foi possível enviar as imagens: ${err.message}`); paths = []; }
    finally { try { ui.notifications.remove?.(note); } catch { /* */ } }
    const cards = [...list.querySelectorAll(".ddi-floor")];
    cards.forEach((card, i) => {
      const url = card.querySelector('input[name="url"]');
      if (url && paths[i]) { url.value = paths[i]; url.dispatchEvent(new Event("input", { bubbles: true })); url.dispatchEvent(new Event("change", { bubbles: true })); }
      const chips = card.querySelector(".ddi-chips");
      if (chips) chips.insertAdjacentHTML("afterbegin", `<span class="ddi-chip is-mod"><i class="fa-solid fa-map"></i>do Atlas</span>`);
    });
    this.atlas = { id: atlas.id ?? null, stairs: atlas.stairs ?? [], floors: atlas.floors };
    const n = this.atlas.stairs.length;
    ui.notifications.info(`Atlas: ${atlas.floors.length} andar(es) prontos${n ? `, ${n} escada(s) para criar` : ""}. Confira as opções e clique em Importar.`);
    this.setPosition({ height: "auto" });
  }

  /** Distribui vários .dd2vtt em cartões de andar, na ordem dos andares do Dungeondraft. */
  async #distributeFiles(files, { quiet = false } = {}) {
    const parsed = await Promise.all(files.map(async (file) => {
      let index = Number.POSITIVE_INFINITY;
      try { index = floorOf(JSON.parse(await file.text())) ?? index; } catch { /* arquivo inválido: vai para o fim */ }
      return { file, index };
    }));
    parsed.sort((a, b) => a.index - b.index || a.file.name.localeCompare(b.file.name, undefined, { numeric: true }));
    const list = this.element.querySelector(".ddi-floors");
    if (parsed.length > 1 && (!game.release || game.release.generation < 14)) {
      ui.notifications.warn("Vários andares exigem Foundry V14 (Scene Levels). Usei só o primeiro arquivo.");
      parsed.length = 1;
    }
    while (list.children.length < parsed.length) {
      list.insertAdjacentHTML("beforeend", floorCardHTML(list.children.length, this.#floorHeight));
    }
    this.#refreshFloors();
    const cards = [...list.querySelectorAll(".ddi-floor")];
    for (const [i, { file }] of parsed.entries()) {
      const input = cards[i].querySelector('input[name="file"]');
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      await this.#onFileChosen(input);
    }
    this.#refreshBottoms();
    if (!quiet) ui.notifications.info(`${parsed.length} andares carregados. Agora cole a URL da imagem de cada um.`);
  }

  static #onAddFloor() {
    if (!game.release || game.release.generation < 14) {
      return ui.notifications.warn("Múltiplos andares exigem Foundry V14 (Scene Levels).");
    }
    const list = this.element.querySelector(".ddi-floors");
    list.insertAdjacentHTML("beforeend", floorCardHTML(list.children.length, this.#floorHeight));
    this.#refreshFloors();
    list.lastElementChild.scrollIntoView({ block: "nearest", behavior: "smooth" });
    this.setPosition({ height: "auto" });
  }

  static #onReverseFloors() {
    const list = this.element.querySelector(".ddi-floors");
    const cards = [...list.children];
    if (cards.length < 2) return;
    for (const card of cards.reverse()) list.append(card);
    list.querySelectorAll('input[name="bottom"]').forEach((i) => delete i.dataset.edited);
    this.#refreshFloors();
    this.#refreshBottoms();
  }

  static #onRemoveFloor(event, target) {
    const list = this.element.querySelector(".ddi-floors");
    if (list.children.length <= 1) return;
    target.closest(".ddi-floor").remove();
    this.#refreshFloors();
    this.#refreshBottoms();
    this.setPosition({ height: "auto" });
  }

  static async #onSubmit(event, form) {
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    submit.classList.add("is-busy");
    try {
      const input = readForm(form, this.art);
      if (this.atlas) {
        const el = form.elements;
        input.atlas = {
          id: this.atlas.id, stairs: el.atlasStairs.checked ? this.atlas.stairs : [],
          update: el.atlasTarget.value ? game.scenes.get(el.atlasTarget.value) ?? null : null,
          keepDoors: el.atlasKeepDoors.checked,
          sounds: { fire: el.atlasSoundFire.checked, water: el.atlasSoundWater.checked, wind: el.atlasSoundWind.checked },
          volume: Number(el.atlasSoundVolume.value)
        };
      }
      const scene = await importScene(input);
      if (scene) this.close();
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(`Falha ao importar: ${err.message}`);
    } finally {
      submit.disabled = false;
      submit.classList.remove("is-busy");
    }
  }
}

function readForm(form, art = { door: null, window: null }) {
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" ? Number(v) : d);
  const el = form.elements;
  const floors = [...form.querySelectorAll(".ddi-floor")].map((card, i) => ({
    file: card.querySelector('input[name="file"]').files[0],
    url: card.querySelector('input[name="url"]').value,
    name: card.querySelector('input[name="floorName"]').value.trim(),
    bottom: num(card.querySelector('input[name="bottom"]').value, i * DEFAULTS.floorHeight),
    start: card.querySelector('input[name="start"]').checked,
    seeBelow: card.querySelector('input[name="floorSeeBelow"]')?.checked ?? true,
    seeAbove: card.querySelector('input[name="floorSeeAbove"]')?.checked ?? true
  }));
  return {
    sceneName: el.sceneName.value.trim(),
    gridDistance: num(el.gridDistance.value, DEFAULTS.gridDistance),
    gridUnits: el.gridUnits.value.trim() || DEFAULTS.gridUnits,
    floorHeight: Math.max(num(el.floorHeight.value, DEFAULTS.floorHeight), 0.01),
    seeBelow: el.seeBelow.checked,
    seeAbove: el.seeAbove?.checked ?? DEFAULTS.seeAbove,
    globalLight: !!el.globalLight?.checked,
    lightsVisionOnly: el.lightsVisionOnly.checked,
    lightAnimate: el.lightAnimate?.checked ?? true,
    lightAlpha: num(el.lightAlpha.value, DEFAULTS.lightAlpha),
    lightExtra: num(el.lightExtra.value, 0),
    lightWalls: el.lightWalls?.value ?? DEFAULTS.lightWalls,
    mergeDoors: el.mergeDoors.checked,
    frameInset: el.frameInset.checked,
    windows: el.windowMode.value,
    windowsOpen: el.windowStartOpen.checked,
    doorOpenSide: form.querySelector('input[name="doorOpenSide"]:checked')?.value ?? "out",
    windowOpenSide: form.querySelector('input[name="windowOpenSide"]:checked')?.value ?? "out",
    windowNoGap: el.windowNoGap.checked,
    artByFrame: el.artByFrame.checked,
    doorStyle: { art: art.door, type: el.doorType.value, sound: el.doorSound.value, vary: el.doorVary.checked, byFrame: el.artByFrame.checked,
      openSide: form.querySelector('input[name="doorOpenSide"]:checked')?.value ?? "out" },
    windowStyle: { art: art.window, type: el.windowType.value, sound: el.windowSound.value, mode: el.windowMode.value, startOpen: el.windowStartOpen.checked,
      noGap: el.windowNoGap.checked, openSide: form.querySelector('input[name="windowOpenSide"]:checked')?.value ?? "out" },
    floors
  };
}

async function importScene(input) {
  const { floors } = input;
  floors.forEach((f, i) => {
    if (!f.file) throw new Error(`Andar ${i + 1}: escolha o arquivo .dd2vtt.`);
    if (!f.url.trim()) throw new Error(`Andar ${i + 1}: informe a URL da imagem.`);
  });

  const supportsLevels = !!Scene.schema.fields.levels;
  if (floors.length > 1 && !supportsLevels) throw new Error("Múltiplos andares exigem Foundry V14.");

  await prepareFloors(floors);
  // Atlas: atualizar a cena que já existe em vez de criar outra.
  if (input.atlas?.update) return updateAtlasScene(input);
  return createScene(input, supportsLevels);
}

/** Lê os arquivos de cada andar e mede as imagens (em paralelo). */
async function prepareFloors(floors) {
  await Promise.all(floors.map(async (f, i) => {
    f.uvtt = JSON.parse(await f.file.text());
    if (!f.uvtt?.resolution?.map_size) throw new Error(`Andar ${i + 1}: arquivo não parece ser .dd2vtt/.uvtt.`);
    const loaded = await loadImageSize(f.url);
    f.url = loaded.url;
    f.size = { w: loaded.w, h: loaded.h };
    // O Drive (e outros) às vezes entrega a imagem reduzida: avisa, porque o mapa fica borrado.
    const res = f.uvtt.resolution;
    const expected = Number(res.map_size?.x) * Number(res.pixels_per_grid);
    if (expected > 0 && loaded.w < expected * 0.8) {
      ui.notifications.warn(`Andar ${i + 1}: a imagem chegou com ${loaded.w} px de largura, mas o mapa foi exportado com ${Math.round(expected)} px. `
        + "O site pode ter reduzido a imagem; o mapa vai funcionar, mas pode ficar borrado.", { permanent: true });
    }
    if (!f.name) f.name = f.uvtt?.nauren?.level?.label || baseName(f.file.name) || `Andar ${i + 1}`;
  }));
}

async function createScene(input, supportsLevels) {
  const { floors } = input;

  // A grade da cena vem do primeiro andar; todos os andares usam a mesma.
  const ref = floors[0];
  const grid = computeGrid(ref.uvtt, ref.size);
  for (const [i, f] of floors.entries()) {
    const g = computeGrid(f.uvtt, f.size);
    if (g.aspectMismatch) ui.notifications.warn(`Andar ${i + 1}: a proporção da imagem difere do mapa original. As paredes podem desalinhar.`);
    const ms = f.uvtt.resolution.map_size;
    if (i > 0 && (ms.x !== ref.uvtt.resolution.map_size.x || ms.y !== ref.uvtt.resolution.map_size.y)) {
      ui.notifications.warn(`Andar ${i + 1}: tamanho em quadrados (${ms.x}×${ms.y}) diferente do andar 1. Exporte todos com o mesmo tamanho de mapa.`);
    }
  }

  const sceneName = input.sceneName || ref.file.name.replace(/\.(dd2vtt|uvtt|json)$/i, "").replace(/[_-]?\d+$/, "") || "Mapa importado";
  const sceneData = {
    name: sceneName,
    width: grid.width,
    height: grid.height,
    padding: 0,
    grid: { type: CONST.GRID_TYPES.SQUARE, size: grid.gridSize, distance: input.gridDistance, units: input.gridUnits },
    tokenVision: true,
    fog: { exploration: true },
    ...globalLightData(input.globalLight),
    // Atlas: lembra de qual mapa veio, para a próxima importação poder atualizar esta cena
    ...(input.atlas?.id ? { flags: { [MODULE_ID]: { atlasId: input.atlas.id } } } : {})
  };

  // Planeja os níveis (V14) ordenados pela elevação.
  const order = floors.map((f, i) => i).sort((a, b) => floors[a].bottom - floors[b].bottom);
  if (supportsLevels) {
    for (const f of floors) f.levelId = f.planId = foundry.utils.randomID();
    const perLevel = Object.fromEntries(floors.map((f) => [f.levelId, { below: f.seeBelow ?? input.seeBelow, above: f.seeAbove ?? input.seeAbove }]));
    const sight = sightLists(floors.map((f) => ({ id: f.levelId, elevation: { bottom: f.bottom } })), { seeBelow: input.seeBelow, seeAbove: input.seeAbove, perLevel });
    sceneData.levels = order.map((i, sortIdx) => {
      const f = floors[i];
      const below = sight.get(f.levelId) ?? [];
      return {
        _id: f.levelId,
        name: f.name,
        sort: sortIdx,
        elevation: { bottom: f.bottom, top: f.bottom + input.floorHeight },
        background: { src: f.url },
        visibility: { levels: below }
      };
    });
    sceneData.initialLevel = (floors.find((f) => f.start) ?? floors[order[0]]).levelId;
  } else {
    sceneData.background = { src: ref.url };
  }

  const scene = await Scene.create(sceneData);

  // Confere os IDs dos níveis criados (por segurança, caso o Foundry gere outros).
  if (supportsLevels) {
    for (const f of floors) {
      if (!scene.levels.get(f.levelId)) {
        const match = scene.levels.find((l) => l.name === f.name);
        if (!match) throw new Error(`O nível "${f.name}" não foi criado.`);
        f.levelId = match.id;
      }
    }
    const wanted = new Set(floors.map((f) => f.levelId));
    const extras = scene.levels.filter((l) => !wanted.has(l.id)).map((l) => l.id);
    if (extras.length) await scene.deleteEmbeddedDocuments("Level", extras);
    const start = (floors.find((f) => f.start) ?? floors[order[0]]).levelId;
    if (scene.initialLevel?.id !== start && scene._source.initialLevel !== start) await scene.update({ initialLevel: start });
  }

  const total = await populateFloors(scene, floors, input, { gridSize: grid.gridSize, supportsLevels });

  // Os IDs podem ter mudado na criação: corrige a lista de visão com os IDs reais.
  if (supportsLevels && floors.length > 1 && floors.some((f) => f.planId !== f.levelId)) {
    const real = new Map(floors.map((f) => [f.planId, f.levelId]));
    await scene.updateEmbeddedDocuments("Level", sceneData.levels.map((l) => ({
      _id: real.get(l._id) ?? l._id, "visibility.levels": [...(l.visibility?.levels ?? [])].map((x) => real.get(x) ?? x)
    })));
  }

  // Lembra as escolhas para a próxima importação e para a ferramenta de estilo.
  const ds = input.doorStyle ?? {}, ws = input.windowStyle ?? {};
  await saveStyle("door", { ...getStyle("door"), art: ds.art?.file ?? "", type: ds.type, sound: ds.sound, vary: ds.vary, openSide: ds.openSide, byFrame: ds.byFrame });
  await saveStyle("window", { ...getStyle("window"), art: ws.art?.file ?? "", type: ws.type, sound: ws.sound, mode: ws.mode, startOpen: ws.startOpen, noGap: ws.noGap, openSide: ws.openSide });

  const scaleNote = Math.abs(grid.scale - 1) > 0.01 ? ` Imagem reescalada para ${Math.round(grid.scale * 100)}% (grade ${grid.gridSize}px).` : "";
  const mergedNote = (total.merged ? ` ${total.merged} porta(s) duplicada(s) juntada(s).` : "")
    + (total.inset ? ` ${total.inset} encaixada(s) na moldura, ${total.doubles} dupla(s).` : "")
    + (total.lightWalls ? ` ${total.lightWalls} trecho(s) de parede deixando a luz passar.` : "")
    + (total.reversed ? ` ${total.reversed} virada(s) para abrir para ${input.doorOpenSide === "in" ? "dentro" : "fora"}.` : "");
  ui.notifications.info(`Cena "${scene.name}" criada: ${floors.length} andar(es), ${total.walls} paredes, ${total.doors} portas, ${total.windows} janelas, ${total.lights} luzes.${mergedNote}${scaleNote}${atlasNote(total)}`);
  return scene;
}

const atlasNote = (t) => (t.sounds ? ` ${t.sounds} som(ns) ambiente.` : "") + (t.stairs ? ` ${t.stairs} escada(s).` : "")
  + (t.locked ? ` ${t.locked} porta(s) trancada(s).` : "") + (t.secret ? ` ${t.secret} secreta(s).` : "") + (t.kept ? ` ${t.kept} porta(s) mantiveram o estado.` : "");

/**
 * Paredes, portas, janelas, luzes e (Atlas) sons de cada andar, e depois as escadas do Atlas.
 * @param {object} o { gridSize, supportsLevels, keep: Map chave → ds das portas a manter }
 */
async function populateFloors(scene, floors, input, { gridSize, supportsLevels, keep = null }) {
  const decorate = await makeDecorator(input);
  const total = { walls: 0, doors: 0, windows: 0, merged: 0, lights: 0, inset: 0, doubles: 0, lightWalls: 0, sounds: 0, stairs: 0, locked: 0, secret: 0, kept: 0 };
  const atlas = input.atlas ?? null;
  const ox = scene.dimensions?.sceneX ?? 0, oy = scene.dimensions?.sceneY ?? 0;
  const paths = Object.fromEntries(Object.entries(SOUND_KINDS).map(([k, v]) => {
    let p; try { p = getSetting(v.setting); } catch { p = defaultSoundPath(k); }
    return [k, p];
  }));
  for (const f of floors) {
    const levelId = supportsLevels ? f.levelId : null;
    const { walls, lights, stats } = convertFloor(f.uvtt, gridSize, {
      gridDistance: input.gridDistance,
      elevation: f.bottom,
      levelId,
      mergeDoors: input.mergeDoors,
      windows: input.windows,
      windowsOpen: input.windowsOpen,
      openSide: input.doorOpenSide,
      windowOpenSide: input.windowOpenSide,
      frameInset: input.frameInset,
      doubleThreshold: Number(getSetting("doubleThreshold")) || 1.6,
      decorate,
      lightsVisionOnly: input.lightsVisionOnly,
      lightAnimate: input.lightAnimate,
      lightAlpha: input.lightAlpha,
      lightExtra: input.lightExtra,
      lightWalls: input.lightWalls
    });
    if (stats.lightWallsIgnored) {
      ui.notifications.warn(`${f.name || "Andar"}: todas as paredes vieram com “Allow Light”. Tratei como paredes normais — confira se o botão Allow Light da ferramenta de parede ficou ligado no Dungeondraft.`, { permanent: true });
    }
    if (ox || oy) {
      for (const w of walls) w.c = [w.c[0] + ox, w.c[1] + oy, w.c[2] + ox, w.c[3] + oy];
      for (const l of lights) { l.x += ox; l.y += oy; }
    }
    if (atlas) {
      for (const w of walls) {
        tagAtlas(w);
        // Reimportação: a porta que não mudou de lugar fica como o mestre deixou (aberta, fechada, trancada)
        if (keep && w.door) { const ds = keep.get(doorKey(w.c, levelId)); if (ds !== undefined) { w.ds = ds; total.kept++; } }
      }
      for (const l of lights) tagAtlas(l);
    }
    if (walls.length) await scene.createEmbeddedDocuments("Wall", walls);
    if (lights.length) await scene.createEmbeddedDocuments("AmbientLight", lights);
    if (atlas) {
      const sounds = floorSoundsData(f.uvtt, { gridSize, gridDistance: input.gridDistance, ox, oy, levelId, elevation: f.bottom, kinds: atlas.sounds, volume: atlas.volume, paths });
      if (sounds.length) {
        try { await scene.createEmbeddedDocuments("AmbientSound", sounds); total.sounds += sounds.length; }
        catch (err) { console.warn(`${MODULE_ID} | sons do Atlas`, err); ui.notifications.warn(`Os sons de "${f.name}" não foram criados: ${err.message}`); }
      }
    }
    total.walls += walls.length - stats.doors - stats.windows;
    total.reversed = (total.reversed ?? 0) + stats.reversed;
    for (const k of ["doors", "windows", "merged", "lights", "inset", "doubles", "lightWalls", "locked", "secret"]) total[k] += stats[k] ?? 0;
  }
  // Escadas do Atlas: regiões "Trocar de andar" ligando os andares.
  if (atlas?.stairs?.length && supportsLevels) {
    try { total.stairs = await createAtlasStairs(scene, atlas.stairs); }
    catch (err) { console.warn(`${MODULE_ID} | escadas do Atlas`, err); ui.notifications.warn(`As escadas não foram criadas: ${err.message}`); }
  }
  return total;
}

/** Chave de uma porta pela posição (meio da porta, arredondado) e pelo andar. */
const doorKey = (c, levelId) => `${Math.round((c[0] + c[2]) / 10)}:${Math.round((c[1] + c[3]) / 10)}:${levelId ?? ""}`;

/**
 * Atlas: atualiza a cena já importada deste mapa. Troca as imagens dos andares e tudo o que veio do Atlas
 * (paredes, portas, janelas, luzes, sons e escadas); tokens, notas, desenhos, tiles e configurações ficam.
 */
async function updateAtlasScene(input) {
  const { floors } = input;
  const scene = input.atlas.update;
  const supportsLevels = !!Scene.schema.fields.levels;
  const gridSize = scene.grid?.size ?? 100;
  const ms = floors[0].uvtt.resolution.map_size;
  // Mesma grade da cena (os tokens não mudam de tamanho); só a área muda se o mapa mudou de tamanho no Atlas.
  const width = Math.round(ms.x * gridSize), height = Math.round(ms.y * gridSize);
  const upd = {};
  if (scene.width !== width) upd.width = width;
  if (scene.height !== height) upd.height = height;
  if (Object.keys(upd).length) await scene.update(upd);

  // Andares: o 1º de baixo do arquivo vai no 1º de baixo da cena, e assim por diante. Andares novos são criados em cima.
  const order = floors.map((f, i) => i).sort((a, b) => floors[a].bottom - floors[b].bottom);
  if (supportsLevels && scene.levels) {
    const levels = levelsByHeight(scene.levels);
    const ups = [], news = [];
    let top = levels.length ? Math.max(...levels.map((l) => l.elevation?.top ?? (l.elevation?.bottom ?? 0) + input.floorHeight)) : 0;
    order.forEach((i, k) => {
      const f = floors[i], lv = levels[k];
      if (lv) { f.levelId = lv.id; f.bottom = lv.elevation?.bottom ?? f.bottom; ups.push({ _id: lv.id, "background.src": f.url }); }
      else {
        f.levelId = foundry.utils.randomID();
        news.push({ _id: f.levelId, name: f.name, sort: k, elevation: { bottom: top, top: top + input.floorHeight }, background: { src: f.url } });
        f.bottom = top; top += input.floorHeight;
      }
    });
    if (ups.length) await scene.updateEmbeddedDocuments("Level", ups);
    if (news.length) {
      const made = await scene.createEmbeddedDocuments("Level", news, { keepId: true });
      news.forEach((n, j) => { const f = floors.find((x) => x.levelId === n._id); if (f && made[j]) f.levelId = made[j].id; });
    }
    if (levels.length > floors.length) ui.notifications.warn(`A cena tem ${levels.length} andares e o mapa ${floors.length}. Os andares a mais ficaram como estavam.`);
  } else {
    await scene.update({ "background.src": floors[order[0]].url });
  }

  // Portas como o mestre deixou, e então apaga o que veio do Atlas na importação anterior.
  const keep = input.atlas.keepDoors ? new Map() : null;
  if (keep) for (const w of scene.walls ?? []) if (w.door && isAtlasDoc(w)) keep.set(doorKey(w.c, levelIdsOf(w)[0] ?? null), w.ds);
  for (const [type, coll] of [["Wall", "walls"], ["AmbientLight", "lights"], ["AmbientSound", "sounds"], ["Region", "regions"]]) {
    const ids = (scene[coll]?.contents ?? []).filter(isAtlasDoc).map((d) => d.id);
    if (ids.length) await scene.deleteEmbeddedDocuments(type, ids);
  }

  const total = await populateFloors(scene, floors, input, { gridSize, supportsLevels, keep });
  ui.notifications.info(`Cena "${scene.name}" atualizada: ${floors.length} andar(es), ${total.walls} paredes, ${total.doors} portas, ${total.windows} janelas, ${total.lights} luzes.${atlasNote(total)}`);
  return scene;
}



/**
 * Põe paredes, portas, janelas e luzes de um .dd2vtt num andar que já existe (gerenciador de andares),
 * usando as últimas escolhas da importação (artes, sons, janelas, lado de abrir).
 */
async function addFloorContent(scene, levelId, uvtt, elevation = 0) {
  const ds = getStyle("door"), ws = getStyle("window");
  const [doorArt, windowArt] = await Promise.all([Library.find("door", ds.art).catch(() => null), Library.find("window", ws.art).catch(() => null)]);
  const input = {
    artByFrame: ds.byFrame !== false,
    doorStyle: { ...ds, art: doorArt },
    windowStyle: { ...ws, art: windowArt }
  };
  const gridSize = scene.grid?.size ?? 100;
  const ms = uvtt.resolution.map_size;
  const expected = { w: Math.round(ms.x * gridSize), h: Math.round(ms.y * gridSize) };
  const dims = scene.dimensions ?? {};
  if ((dims.sceneWidth ?? scene.width) && Math.abs((dims.sceneWidth ?? scene.width) - expected.w) > gridSize / 2) {
    ui.notifications.warn(`O mapa novo tem ${ms.x}×${ms.y} quadrados e não bate com o tamanho da cena. As paredes podem desalinhar.`);
  }
  const { walls, lights, stats } = convertFloor(uvtt, gridSize, {
    gridDistance: scene.grid?.distance ?? DEFAULTS.gridDistance,
    elevation,
    levelId,
    mergeDoors: DEFAULTS.mergeDoors,
    windows: ws.mode ?? DEFAULTS.windowMode,
    windowsOpen: !!ws.startOpen,
    openSide: ds.openSide ?? "out",
    windowOpenSide: ws.openSide ?? "out",
    frameInset: DEFAULTS.frameInset,
    doubleThreshold: Number(getSetting("doubleThreshold")) || 1.6,
    decorate: await makeDecorator(input),
    lightsVisionOnly: DEFAULTS.lightsVisionOnly,
    lightAnimate: DEFAULTS.lightAnimate,
    lightAlpha: DEFAULTS.lightAlpha,
    lightExtra: 0,
    lightWalls: DEFAULTS.lightWalls
  });
  // Mesma origem da cena (sem padding nas cenas criadas pelo importador).
  const ox = dims.sceneX ?? 0, oy = dims.sceneY ?? 0;
  if (ox || oy) {
    for (const w of walls) w.c = [w.c[0] + ox, w.c[1] + oy, w.c[2] + ox, w.c[3] + oy];
    for (const l of lights) { l.x += ox; l.y += oy; }
  }
  if (walls.length) await scene.createEmbeddedDocuments("Wall", walls);
  if (lights.length) await scene.createEmbeddedDocuments("AmbientLight", lights);
  return { walls: walls.length - stats.doors - stats.windows, doors: stats.doors, windows: stats.windows, lights: stats.lights };
}

Hooks.on("renderSceneDirectory", (app, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || !game.user.isGM || root.querySelector(`.${MODULE_ID}-btn`)) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `${MODULE_ID}-btn`;
  btn.innerHTML = '<i class="fa-solid fa-map-location-dot"></i> Importar Dungeondraft';
  btn.addEventListener("click", () => new DD2VTTImporter().render({ force: true }));
  const style = document.createElement("button");
  style.type = "button";
  style.className = `${MODULE_ID}-btn ${MODULE_ID}-style-btn`;
  style.innerHTML = '<i class="fa-solid fa-door-open"></i> Estilo de portas';
  style.title = "Trocar arte, animação e som das portas e janelas da cena aberta";
  style.addEventListener("click", () => {
    if (!canvas?.scene) return ui.notifications.warn("Abra uma cena primeiro.");
    DoorStyleTool.open();
  });
  const target = root.querySelector(".directory-header .header-actions")
    ?? root.querySelector(".directory-header .action-buttons")
    ?? root.querySelector(".directory-header");
  const lights = document.createElement("button");
  lights.type = "button";
  lights.className = `${MODULE_ID}-btn ${MODULE_ID}-style-btn`;
  lights.innerHTML = '<i class="fa-solid fa-lightbulb"></i> Luzes da cena';
  lights.title = "Aumentar ou diminuir o raio das luzes da cena aberta";
  lights.addEventListener("click", () => SceneLightsTool.open());
  const floors = document.createElement("button");
  floors.type = "button";
  floors.className = `${MODULE_ID}-btn ${MODULE_ID}-style-btn`;
  floors.innerHTML = '<i class="fa-solid fa-layer-group"></i> Andares';
  floors.title = "Andares da cena aberta: nomes, alturas, imagens, escadas e elevadores";
  floors.addEventListener("click", () => FloorsManager.open());
  target?.append(btn, style, lights, floors);
});

// Botão "Estilo da porta" dentro da configuração de cada porta/janela (clique duplo na porta).
Hooks.on("renderWallConfig", (app, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0];
  const doc = app.document ?? app.object;
  if (!root || !game.user.isGM || !doc || root.querySelector(`.${MODULE_ID}-wallcfg`)) return;
  const box = document.createElement("div");
  box.className = `${MODULE_ID}-wallcfg`;
  box.innerHTML = `<button type="button"><i class="fa-solid fa-door-open"></i> Estilo da porta (galeria de artes)</button>`;
  box.querySelector("button").addEventListener("click", () => {
    const wall = canvas?.walls?.get?.(doc.id);
    if (wall) {
      if (!canvas.walls.active) canvas.walls.activate?.();
      wall.control({ releaseOthers: true });
    }
    app.close?.();
    DoorStyleTool.open();
  });
  const form = root.querySelector("form") ?? root.querySelector(".window-content") ?? root;
  form.prepend(box);
});

Hooks.once("init", () => { registerSettings(); installLevelHUD(); installUpperFade(); installTokenLevelFix(); });
Hooks.once("setup", () => installNoGapPatch());

// Botão "Estilo de portas e janelas" na barra da camada de Paredes.
Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user?.isGM) return;
  const walls = Array.isArray(controls) ? controls.find((c) => c.name === "walls") : controls.walls;
  if (!walls) return;
  const tool = {
    name: "dd2vtt-door-style",
    title: "Estilo de portas e janelas",
    icon: "fa-solid fa-door-open",
    order: 100,
    button: true,
    visible: true,
    onChange: () => DoorStyleTool.open(),
    onClick: () => DoorStyleTool.open()
  };
  if (Array.isArray(walls.tools)) walls.tools.push(tool);
  else walls.tools[tool.name] = tool;

  // Botão "Andares" nas camadas de Tiles e de Regiões.
  for (const name of ["tiles", "regions"]) {
    const ctl = Array.isArray(controls) ? controls.find((c) => c.name === name) : controls[name];
    if (!ctl) continue;
    const ft = {
      name: "dd2vtt-floors", title: "Andares, escadas e elevadores", icon: "fa-solid fa-layer-group",
      order: 101, button: true, visible: true,
      onChange: () => FloorsManager.open(), onClick: () => FloorsManager.open()
    };
    if (Array.isArray(ctl.tools)) ctl.tools.push(ft);
    else ctl.tools[ft.name] = ft;
  }

  const lighting = Array.isArray(controls) ? controls.find((c) => c.name === "lighting") : controls.lighting;
  if (lighting) {
    const lt = {
      name: "dd2vtt-scene-lights", title: "Luzes da cena (ajustar raio)", icon: "fa-solid fa-arrows-left-right-to-line",
      order: 100, button: true, visible: true,
      onChange: () => SceneLightsTool.open(), onClick: () => SceneLightsTool.open()
    };
    if (Array.isArray(lighting.tools)) lighting.tools.push(lt);
    else lighting.tools[lt.name] = lt;
  }
});

// Também acessível por macro:
//   game.modules.get("dd2vtt-url-importer").api.open()        → importador
//   game.modules.get("dd2vtt-url-importer").api.doorStyle()   → estilo de portas e janelas
//   game.modules.get("dd2vtt-url-importer").api.lights()      → luzes da cena
//   game.modules.get("dd2vtt-url-importer").api.floors()      → andares, escadas e elevadores
Hooks.once("ready", () => {
  game.modules.get(MODULE_ID).api = {
    open: () => new DD2VTTImporter().render({ force: true }),
    doorStyle: () => DoorStyleTool.open(),
    lights: () => SceneLightsTool.open(),
    floors: () => FloorsManager.open(),
    importScene,
    addFloorContent,
    fadeDebug: debugUpperFade
  };
});
