import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Mesh, type MeshStandardMaterial, type Object3D } from 'three';
import { parseManifest } from '../../src/assets';
import { Vehicle } from '../../src/game/vehicles';
import { CollisionGroup, RapierPhysics } from '../../src/physics';

/** T0030: the generated vehicle .glb files load, meet the size/material/wheel rules and drive. */
const MODELS = [
  { id: 'vehicle.car01', def: 'sedan' },
  { id: 'vehicle.bike01', def: 'bike' },
  { id: 'vehicle.truck01', def: 'truck' },
];
const manifest = parseManifest(
  JSON.parse(readFileSync(new URL('../../public/assets/manifest.json', import.meta.url), 'utf8')),
);

async function load(id: string): Promise<{ scene: Object3D; bytes: number }> {
  const buf = readFileSync(new URL(`../../public/${manifest.assets[id]!.url}`, import.meta.url));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new GLTFLoader().parseAsync(ab, '');
  return { scene: gltf.scene, bytes: buf.byteLength };
}

const open: RapierPhysics[] = [];
afterEach(() => {
  for (const p of open.splice(0)) p.dispose();
});

describe('vehicle glTF assets', () => {
  for (const m of MODELS) {
    it(`${m.id}: under 150 KB, named wheels, albedo + metalness materials`, async () => {
      const { scene, bytes } = await load(m.id);
      expect(bytes).toBeLessThan(150 * 1024);
      for (const n of ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'])
        expect(scene.getObjectByName(n), n).toBeDefined();
      let meshes = 0;
      scene.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        meshes++;
        const mat = o.material as MeshStandardMaterial;
        expect(mat.color).toBeDefined();
        expect(typeof mat.metalness).toBe('number');
      });
      expect(meshes).toBeGreaterThan(5);
    });

    it(`${m.id}: attaches to the Vehicle class and drives without errors`, async () => {
      const { scene } = await load(m.id);
      const p = new RapierPhysics();
      await p.init();
      open.push(p);
      p.createBody({
        type: 'static',
        position: { x: 0, y: -0.5, z: 0 },
        shapes: [{ kind: 'box', halfExtents: { x: 600, y: 0.5, z: 600 } }],
        group: CollisionGroup.WORLD_STATIC,
        friction: 0.9,
      });
      const car = new Vehicle(p, m.def, { model: scene });
      expect(car.object3D).not.toBe(scene); // cloned
      car.setInput({ throttle: 1, steer: 0.3 });
      for (let i = 0; i < 180; i++) {
        car.update(1 / 60);
        p.step(1 / 60);
        car.postStep();
        car.syncView(1);
      }
      expect(car.speed).toBeGreaterThan(2);
      expect(Number.isFinite(car.position.y)).toBe(true);
      // The wheel nodes of the model are the ones being posed (they steer).
      expect(car.object3D!.getObjectByName('wheel_FL')!.rotation.y).not.toBe(0);
      car.dispose();
    });
  }

  it('a model missing a wheel node fails with a clear message', async () => {
    const { scene } = await load('vehicle.car01');
    scene.getObjectByName('wheel_RR')!.removeFromParent();
    const p = new RapierPhysics();
    await p.init();
    open.push(p);
    expect(() => new Vehicle(p, 'sedan', { model: scene })).toThrow(/wheel_RR/);
  });
});
