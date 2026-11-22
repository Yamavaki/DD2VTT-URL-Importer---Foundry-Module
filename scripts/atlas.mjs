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
 * O importador separa os andares em cartões, envia as imagens para o servidor do Foundry
 * (ou para a Biblioteca de Assets da Forge) e preenche as URLs sozinho. Depois de criar a cena,
 * as escadas viram regiões "Trocar de andar".
 */
import { MODULE_ID } from "./library.mjs";
import { levelsByHeight, cellsToRects, cellRectsToPixels, passageRegionData, cellKey } from "./levels.mjs";
import { changeLevelType } from "./floors.mjs";

export const isAtlasFile = (json) => json?.format === "atlas-vtt" && Array.isArray(json.floors);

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
export async function uploadAtlasImages(atlas, progress = () => {}) {
  const FP = filePicker();
  if (!FP?.upload) throw new Error("Este Foundry não deixa enviar arquivos pelo módulo.");
  const source = uploadSource();
  const folder = `atlas/${slug(atlas.name)}`;
  await ensureDir(FP, source, folder);
  const paths = [];
  for (const [i, floor] of atlas.floors.entries()) {
    progress(i, atlas.floors.length);
    if (!floor.image) { paths.push(""); continue; }
    const fmt = floor.image_format || "webp";
    const name = `${slug(atlas.name)}-andar${i + 1}.${fmt === "jpeg" ? "jpg" : fmt}`;
    const file = new File([base64ToBytes(floor.image)], name, { type: `image/${fmt}` });
    const res = await FP.upload(source, folder, file, {}, { notify: false });
    paths.push(res?.path ?? `${folder}/${name}`);
  }
  return paths;
}

/** Os andares do arquivo, cada um como um .uvtt separado (sem a imagem), na ordem de baixo para cima. */
export function atlasFloorFiles(atlas) {
  return atlas.floors.map((floor, i) => {
    const { image, image_format, ...rest } = floor;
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
    const a = levels[s.from], b = levels[s.to];
    if (!a || !b || a === b || !s.cells?.length) continue;
    const cells = new Set(s.cells.map(([x, y]) => cellKey(x, y)));
    const rects = cellRectsToPixels(cellsToRects(cells), size, ox, oy);
    data.push(passageRegionData({ rects, levels: [a, b], kind: s.kind === "elevator" ? "elevator" : "stairs", behaviorType: type, moduleId: MODULE_ID }));
  }
  if (data.length) await scene.createEmbeddedDocuments("Region", data);
  return data.length;
}
