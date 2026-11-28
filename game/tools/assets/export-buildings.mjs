import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';
import { buildingAtlas } from './building-atlas.mjs';
import { buildingMesh } from './building-mesh.mjs';

const root = new URL('../../', import.meta.url);
const manifestPath = new URL('public/assets/manifest.json', root);
const outputDir = new URL('public/assets/buildings/', root);
const specs = JSON.parse(await readFile(new URL('assets/buildings/variants.json', root), 'utf8'));
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const validator = createRequire(import.meta.url)('gltf-validator');
const {
  module: { BUILDING_STYLES },
} = await runnerImport(fileURLToPath(new URL('src/game/world/cityTypes.ts', root)), {
  root: fileURLToPath(root),
  configFile: false,
  logLevel: 'error',
});
const {
  module: { mulberry32 },
} = await runnerImport(fileURLToPath(new URL('src/game/world/rng.ts', root)), {
  root: fileURLToPath(root),
  configFile: false,
  logLevel: 'error',
});

const generated = new Map();
for (const spec of specs) {
  const style = spec.id.replace(/\d+$/, '');
  const id = `building.${spec.id}`;
  if (!BUILDING_STYLES.includes(style) || !/^\d{2}$/.test(spec.id.slice(style.length)) || generated.has(id)) {
    throw new Error(`Invalid or duplicate building id ${id}`);
  }
  validateSpec(spec);
  const hash = createHash('sha256').update(id).digest();
  const mesh = buildingMesh(spec);
  const png = buildingAtlas(spec, mulberry32(hash.readUInt32LE(0)));
  const { bytes, bounds } = exportGlb(spec, mesh, png, style);
  const report = await validator.validateBytes(bytes);
  const triangles = mesh.indices.length / 3;
  if (bytes.length >= 200_000 || triangles > 2_000 || report.issues.numErrors || report.issues.numWarnings) {
    throw new Error(`${id}: ${bytes.length} bytes, ${triangles} triangles, ${JSON.stringify(report.issues)}`);
  }
  const url = `assets/buildings/${spec.id}.glb`;
  generated.set(id, {
    bytes,
    entry: {
      type: 'gltf',
      url,
      bytes: bytes.length,
      triangles,
      bounds,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      meta: { style, ...mesh.placement },
    },
  });
}
if (generated.size < 10) throw new Error('At least 10 building variants are required');

// Validate the whole set before publishing files. Preserve other asset categories.
await mkdir(outputDir, { recursive: true });
for (const [id, entry] of Object.entries(manifest.assets)) {
  if (id.startsWith('building.') && !generated.has(id)) {
    throw new Error(
      `Remove the retired building ${id} and its generated file before rebuilding (${entry.url})`,
    );
  }
}
for (const [id, { bytes, entry }] of generated) {
  await writeFile(new URL(`public/${entry.url}`, root), bytes);
  manifest.assets[id] = entry;
  console.log(`${id}: ${entry.bytes} bytes, ${entry.triangles} triangles`);
}
manifest.assets = Object.fromEntries(
  Object.entries(manifest.assets).sort(([a], [b]) => a.localeCompare(b, 'en')),
);
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

function validateSpec(spec) {
  const positive = (value) => Number.isFinite(value) && value > 0;
  const oneOf = (value, values) => values.includes(value);
  if (
    !Array.isArray(spec.tiers) ||
    !spec.tiers.length ||
    !positive(spec.floorHeight) ||
    !positive(spec.groundHeight) ||
    !oneOf(spec.entry, ['door', 'shop', 'loading']) ||
    !oneOf(spec.finish, ['stucco', 'stone', 'brick', 'glass', 'metal']) ||
    !oneOf(spec.detail, [undefined, 'bands', 'balconies', 'awning']) ||
    (spec.roofKind === undefined
      ? spec.roofRise !== undefined
      : !oneOf(spec.roofKind, ['hip', 'gable']) || !positive(spec.roofRise))
  ) {
    throw new Error(`Invalid building specification: ${spec.id}`);
  }
  for (const [i, tier] of spec.tiers.entries()) {
    const below = spec.tiers[i - 1];
    if (
      !Array.isArray(tier) ||
      tier.length !== 3 ||
      !tier.every(positive) ||
      !Number.isInteger(tier[2]) ||
      (below && (tier[0] > below[0] || tier[1] > below[1]))
    ) {
      throw new Error(`Invalid tier ${i} in ${spec.id}`);
    }
  }
}

/** Write the single-primitive GLB directly so the procedural PNG needs no DOM or canvas shim. */
function exportGlb(spec, mesh, png, style) {
  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  let offset = 0;

  function view(bytes, target) {
    const index = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    const padding = (4 - (bytes.length % 4)) % 4;
    chunks.push(bytes, Buffer.alloc(padding));
    offset += bytes.length + padding;
    return index;
  }

  function attribute(values, size, target) {
    const indices = target === 34963;
    const bytes = Buffer.alloc(values.length * (indices ? 2 : 4));
    const min = Array(size).fill(Infinity);
    const max = Array(size).fill(-Infinity);
    for (const [i, value] of values.entries()) {
      const stored = indices ? value : Math.fround(value);
      if (indices) bytes.writeUInt16LE(stored, i * 2);
      else bytes.writeFloatLE(stored, i * 4);
      const axis = i % size;
      min[axis] = Math.min(min[axis], stored);
      max[axis] = Math.max(max[axis], stored);
    }
    const index = accessors.length;
    accessors.push({
      bufferView: view(bytes, target),
      componentType: indices ? 5123 : 5126,
      count: values.length / size,
      type: ['SCALAR', 'VEC2', 'VEC3'][size - 1],
      min,
      max,
    });
    return index;
  }

  const attributes = {
    POSITION: attribute(mesh.positions, 3, 34962),
    NORMAL: attribute(mesh.normals, 3, 34962),
    TEXCOORD_0: attribute(mesh.uvs, 2, 34962),
  };
  const indices = attribute(mesh.indices, 1, 34963);
  const image = view(png);
  const { min, max } = accessors[attributes.POSITION];
  const document = {
    asset: { version: '2.0', generator: 'Neon Coast building generator' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: spec.id, mesh: 0, extras: { style, ...mesh.placement } }],
    meshes: [{ primitives: [{ attributes, indices, material: 0 }] }],
    materials: [
      {
        name: `mat_facade_${style}`,
        pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.82 },
      },
    ],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 }],
    images: [{ bufferView: image, mimeType: 'image/png' }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }],
  };
  const json = Buffer.from(JSON.stringify(document));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(20);
  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + jsonLength + offset, 8);
  header.writeUInt32LE(jsonLength, 12);
  header.write('JSON', 16);
  const binaryHeader = Buffer.alloc(8);
  binaryHeader.writeUInt32LE(offset);
  binaryHeader.write('BIN\0', 4);
  return {
    bytes: Buffer.concat([
      header,
      json,
      Buffer.alloc(jsonLength - json.length, 0x20),
      binaryHeader,
      ...chunks,
    ]),
    bounds: { min, max },
  };
}
