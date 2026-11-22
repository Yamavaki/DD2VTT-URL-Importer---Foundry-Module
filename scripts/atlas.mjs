/**
 * Arquivo único do Atlas (.atlasvtt).
 *
 * Um JSON com todos os andares de um mapa de batalha do Atlas:
 *   {
 *     format: "atlas-vtt", version: 1, name, grid: { distance, units, floorHeight },
 *     floors: [ UVTT de cada andar (mesmo formato do .dd2vtt, coordenadas em quadrados),
 *               com a imagem embutida em `image` (base64) e `image_format` ("webp"/"png"),
 *               e o bloco `nauren` igual ao do mod do Dungeondraft:
 *               level { label, floor, index, count }, light_walls, e em cada portal
 *               nauren { texture (nome da moldura FA), opening, frameOnly, leaf, double, open } ],
 *     stairs: [ { kind: "stairs"|"elevator", from, to, cells: [[x, y], ...] } ]   // andares contados de baixo (0 = térreo)
 *   }
 *
 * Versão 2 (Atlas 1.49+): o .atlasvtt é um zip com "atlas.json" (o mesmo JSON, com `image_file` no lugar de `image`)
 * e as imagens dos andares soltas (andar1.webp…). Também traz `id` (o mesmo mapa do Atlas, para atualizar a cena),
 * e em cada andar `nauren.sounds` [{kind: "fire"|"water"|"wind", x, y, radius}] (em quadrados) e, nas portas,
 * `locked`, `secret`, `sound` (chave de CONFIG.Wall.doorSounds; null = automático) e `material`.
 *
 * O importador separa os andares em cartões, envia as imagens para o servidor do Foundry
 * (ou para a Biblioteca de Assets da Forge) e preenche as URLs sozinho. Depois de criar a cena,
 * as escadas viram regiões "Trocar de andar".
 */
import { MODULE_ID } from "./library.mjs";
import { levelsByHeight, cellsToRects, cellRectsToPixels, passageRegionData, cellKey } from "./levels.mjs";
import { changeLevelType } from "./floors.mjs";

export const isAtlasFile = (json) => json?.format === "atlas-vtt" && Array.isArray(json.floors);

/* ---------- leitura do arquivo (JSON antigo ou zip) ---------- */

/** Lê as entradas de um zip (sem compressão ou deflate). Devolve Map nome → Uint8Array. */
export async function unzip(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let end = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65558); i--) if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("zip inválido (fim do diretório não encontrado)");
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  const dec = new TextDecoder();
  const out = new Map();
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("zip inválido (diretório)");
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = u8.subarray(start, start + csize);
    if (method === 0) out.set(name, raw);
    else if (method === 8) {
      if (typeof DecompressionStream !== "function") throw new Error("Este navegador não descompacta zip; exporte do Atlas sem compactar.");
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      out.set(name, new Uint8Array(await new Response(stream).arrayBuffer()));
    } else throw new Error(`zip: compressão ${method} não suportada`);
  }
  return out;
}

/**
 * Lê um .atlasvtt (JSON da versão 1 ou zip da versão 2). Devolve o JSON com `_images` (Map nome → Blob) no zip.
 * @returns {Promise<object|null>}
 */
export async function readAtlasFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const entries = await unzip(buf);
    const js = entries.get("atlas.json");
    if (!js) return null;
    const atlas = JSON.parse(new TextDecoder().decode(js));
    atlas._images = new Map();
    for (const f of atlas.floors ?? []) {
      const data = f.image_file && entries.get(f.image_file);
      if (data) atlas._images.set(f.image_file, new Blob([data], { type: `image/${f.image_format || "webp"}` }));
    }
    return atlas;
  }
  try { return JSON.parse(new TextDecoder().decode(buf)); } catch { return null; }
}

/** Cenas já importadas deste mesmo mapa do Atlas (mais nova primeiro). */
export function atlasScenes(atlas) {
  if (!atlas?.id) return [];
  return (game.scenes?.contents ?? []).filter((s) => s.getFlag?.(MODULE_ID, "atlasId") === atlas.id)
    .sort((a, b) => (b._stats?.modifiedTime ?? 0) - (a._stats?.modifiedTime ?? 0));
}

/** Marca o documento como criado pela importação do Atlas (para a reimportação saber o que trocar). */
export function tagAtlas(data) {
  data.flags = { ...(data.flags ?? {}), [MODULE_ID]: { ...(data.flags?.[MODULE_ID] ?? {}), atlas: true } };
  return data;
}
export const isAtlasDoc = (doc) => !!(doc?.flags?.[MODULE_ID]?.atlas ?? doc?._source?.flags?.[MODULE_ID]?.atlas);

/* ---------- sons ambiente ---------- */

export const SOUND_KINDS = {
  fire: { label: "Fogo", setting: "soundFire", file: "fogo.ogg", volume: 0.45 },
  water: { label: "Água", setting: "soundWater", file: "agua.ogg", volume: 0.5 },
  wind: { label: "Vento", setting: "soundWind", file: "vento.ogg", volume: 0.35 }
};
export const defaultSoundPath = (kind) => `modules/${MODULE_ID}/sounds/${SOUND_KINDS[kind].file}`;

/** Quantos sons de cada tipo o arquivo traz. */
export function soundCounts(atlas) {
  const n = { fire: 0, water: 0, wind: 0 };
  for (const f of atlas?.floors ?? []) for (const s of f.nauren?.sounds ?? []) if (s.kind in n) n[s.kind]++;
  return n;
}

/**
 * Sons ambiente de um andar como dados de AmbientSound, presos ao nível do andar.
 * @param {object} uvtt  andar do arquivo
 * @param {object} o  { gridSize, gridDistance, ox, oy, levelId, elevation, kinds: {fire, water, wind}, volume, paths }
 */
export function floorSoundsData(uvtt, o) {
  const out = [];
  for (const s of uvtt?.nauren?.sounds ?? []) {
    if (!o.kinds?.[s.kind]) continue;
    const path = o.paths?.[s.kind];
    if (!path) continue;
    const vol = Math.min(Math.max((SOUND_KINDS[s.kind]?.volume ?? 0.5) * (o.volume ?? 1) * 2, 0), 1);
    out.push(tagAtlas({
      x: Math.round(o.ox + s.x * o.gridSize), y: Math.round(o.oy + s.y * o.gridSize),
      radius: Math.max(1, Number(s.radius) || 5) * o.gridDistance,
      path, volume: vol, easing: true, walls: true, hidden: false,
      elevation: o.elevation ?? 0,
      ...(o.levelId ? { levels: [o.levelId] } : {}),
      flags: { [MODULE_ID]: { sound: s.kind } }
    }));
  }
  return out;
}

const slug = (s) => String(s || "mapa").normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "mapa";

const filePicker = () => foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
const uploadSource = () => (globalThis.ForgeVTT?.usingTheForge ? "forgevtt" : "data");

/** Cria as pastas do caminho, uma por uma (ignora as que já existem). */
async function ensureDir(FP, source, path) {
  let cur = "";
  for (const part of path.split("/").filter(Boolean)) {
    cur = cur ? `${cur}/${part}` : part;
    try { await FP.createDirectory(source, cur); } catch { /* já existe */ }
  }
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Envia a imagem de cada andar para o Foundry (pasta "atlas/<nome-do-mapa>/") e devolve os caminhos.
 * @param {object} atlas  conteúdo do .atlasvtt
 * @param {Function} progress (i, total) => void
 */
export async function uploadAtlasImages(atlas, progress = () => {}, { stamp = "" } = {}) {
  const FP = filePicker();
  if (!FP?.upload) throw new Error("Este Foundry não deixa enviar arquivos pelo módulo.");
  const source = uploadSource();
  const folder = `atlas/${slug(atlas.name)}`;
  await ensureDir(FP, source, folder);
  const paths = [];
  for (const [i, floor] of atlas.floors.entries()) {
    progress(i, atlas.floors.length);
    const blob = floor.image_file ? atlas._images?.get(floor.image_file) : null;
    if (!floor.image && !blob) { paths.push(""); continue; }
    const fmt = floor.image_format || "webp";
    const name = `${slug(atlas.name)}-andar${i + 1}${stamp ? `-${stamp}` : ""}.${fmt === "jpeg" ? "jpg" : fmt}`;
    const file = new File([blob ?? base64ToBytes(floor.image)], name, { type: `image/${fmt}` });
    const res = await FP.upload(source, folder, file, {}, { notify: false });
    paths.push(res?.path ?? `${folder}/${name}`);
  }
  return paths;
}

/** Os andares do arquivo, cada um como um .uvtt separado (sem a imagem), na ordem de baixo para cima. */
export function atlasFloorFiles(atlas) {
  return atlas.floors.map((floor, i) => {
    const { image, image_format, image_file, ...rest } = floor;
    return new File([JSON.stringify(rest)], `${slug(atlas.name)}-andar${i + 1}.uvtt`, { type: "application/json" });
  });
}

/**
 * Cria as escadas do arquivo como regiões "Trocar de andar" na cena recém-criada.
 * Os andares da cena são casados pela altura (o 1º de baixo é o andar 0 do Atlas).
 */
export async function createAtlasStairs(scene, stairs) {
  const type = changeLevelType();
  if (!type || !stairs?.length || !scene?.levels) return 0;
  const levels = levelsByHeight(scene.levels);
  const size = scene.grid?.size ?? 100;
  const ox = scene.dimensions?.sceneX ?? 0, oy = scene.dimensions?.sceneY ?? 0;
  const data = [];
  for (const s of stairs) {
    // levels: escada que passa por vários andares (poço de escada); senão liga só from e to
    const chosen = (Array.isArray(s.levels) && s.levels.length > 1 ? s.levels : [s.from, s.to]).map((k) => levels[k]).filter(Boolean);
    if (new Set(chosen).size < 2 || !s.cells?.length) continue;
    const cells = new Set(s.cells.map(([x, y]) => cellKey(x, y)));
    const rects = cellRectsToPixels(cellsToRects(cells), size, ox, oy);
    data.push(tagAtlas(passageRegionData({ rects, levels: [...new Set(chosen)], kind: s.kind === "elevator" ? "elevator" : "stairs", behaviorType: type, moduleId: MODULE_ID })));
  }
  if (data.length) await scene.createEmbeddedDocuments("Region", data);
  return data.length;
}
