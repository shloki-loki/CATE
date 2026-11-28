#!/usr/bin/env node
/**
 * Build the vehicle models as binary glTF 2.0 and validate them (T0030).
 *
 *   npm run vehicles:export
 *
 * Writes public/assets/vehicles/{car01,bike01,truck01}.glb and registers them in
 * public/assets/manifest.json as vehicle.car01 / vehicle.bike01 / vehicle.truck01.
 * Fails (exit 1) if a file has glTF validator errors, is 150 KB or larger, lacks any of the
 * wheel nodes wheel_FL/FR/RL/RR, or has a material without base colour and metallic factor.
 * Models are original, built from boxes and cylinders by src/game/vehicles/vehicleView.ts.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BYTES = 150 * 1024;
const MODELS = [
  { id: 'vehicle.car01', file: 'car01.glb', def: 'sedan' },
  { id: 'vehicle.bike01', file: 'bike01.glb', def: 'bike' },
  { id: 'vehicle.truck01', file: 'truck01.glb', def: 'truck' },
];

const { module: game } = await runnerImport(resolve(root, 'src/game/vehicles/index.ts'), {
  root,
  configFile: false,
  logLevel: 'error',
});
const { module: assets } = await runnerImport(resolve(root, 'src/assets/gltfExport.ts'), {
  root,
  configFile: false,
  logLevel: 'error',
});
const validator = createRequire(import.meta.url)('gltf-validator');

const outDir = resolve(root, 'public/assets/vehicles');
mkdirSync(outDir, { recursive: true });
const manifestPath = resolve(root, 'public/assets/manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
let failed = false;

for (const m of MODELS) {
  const parts = game.vehicleView(game.getVehicleDef(m.def));
  // Give every material a stable name (mat_<n>) so the file is readable in other tools.
  const seen = new Map();
  parts.root.traverse((o) => {
    if (!o.isMesh) return;
    if (!seen.has(o.material)) {
      const base = o.material.name || `mat_${seen.size}`;
      seen.set(o.material, base);
      o.material.name = base;
    }
  });
  const glb = new Uint8Array(await assets.exportGlb(parts.root));
  writeFileSync(resolve(outDir, m.file), glb);

  const report = await validator.validateBytes(glb, { maxIssues: 100 });
  // Parse the JSON chunk to check wheels and materials.
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + dv.getUint32(12, true))));
  const names = new Set((json.nodes ?? []).map((n) => n.name));
  const missing = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'].filter((n) => !names.has(n));
  const badMat = (json.materials ?? []).filter(
    (x) =>
      !x.pbrMetallicRoughness ||
      !Array.isArray(x.pbrMetallicRoughness.baseColorFactor) ||
      typeof x.pbrMetallicRoughness.metallicFactor !== 'number',
  );
  const errors = report.issues.numErrors;
  const ok = errors === 0 && glb.byteLength < MAX_BYTES && missing.length === 0 && badMat.length === 0;
  if (!ok) failed = true;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${m.id}: ${glb.byteLength} bytes, ${(json.nodes ?? []).length} nodes, ` +
      `${(json.materials ?? []).length} materials, validator ${errors} errors/${report.issues.numWarnings} warnings` +
      (missing.length ? `, missing ${missing.join(',')}` : '') +
      (badMat.length ? `, ${badMat.length} materials lack baseColor/metallic` : ''),
  );
  for (const x of report.issues.messages.filter((i) => i.severity <= 1))
    console.log(`  ${x.code}: ${x.message} (${x.pointer ?? ''})`);
  manifest.assets[m.id] = { url: `assets/vehicles/${m.file}`, type: 'gltf', bytes: glb.byteLength };
}

writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
process.exit(failed ? 1 : 0);
