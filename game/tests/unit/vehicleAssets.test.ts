import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Mesh, type BufferGeometry, type MeshStandardMaterial, type Object3D } from 'three';
import { parseManifest } from '../../src/assets';
import { Vehicle, WHEEL_NAMES } from '../../src/game/vehicles';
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
      for (const name of WHEEL_NAMES) {
        const pivots = scene.getObjectsByProperty('name', name);
        expect(pivots, name).toHaveLength(1);
        expect(pivots[0]!.children, name).toHaveLength(1);
      }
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
      if (m.def === 'bike') {
        const model = car.object3D!;
        for (const [axle, name] of ['visual_wheel_front', 'visual_wheel_rear'].entries()) {
          const left = model.getObjectByName(WHEEL_NAMES[axle * 2]!)!;
          const right = model.getObjectByName(WHEEL_NAMES[axle * 2 + 1]!)!;
          const visual = model.getObjectByName(name)!;
          expect(left.position.x - right.position.x).toBeCloseTo(0.9);
          expect(visual.position.x).toBe(0);
          expect(visual.position.y).toBeCloseTo((left.position.y + right.position.y) / 2);
          expect(visual.position.z).toBeCloseTo(left.position.z);
          expect(visual.rotation.y).toBeCloseTo((left.rotation.y + right.rotation.y) / 2);
          expect(visual.children[0]!.rotation.x).toBeCloseTo(
            (left.children[0]!.rotation.x + right.children[0]!.rotation.x) / 2,
          );
          expect(Math.abs(visual.children[0]!.rotation.x)).toBeGreaterThan(0.1);
        }
      }
      car.dispose();
    });
  }

  it('the exported bike has two centreline tyres and mesh-free support pivots', async () => {
    const { scene } = await load('vehicle.bike01');
    for (const name of WHEEL_NAMES) {
      scene.getObjectByName(name)!.traverse((node) => {
        expect(node).not.toBeInstanceOf(Mesh);
      });
    }
    const front = scene.getObjectByName('visual_wheel_front')!;
    const rear = scene.getObjectByName('visual_wheel_rear')!;
    expect(front.position.x).toBe(0);
    expect(rear.position.x).toBe(0);
    expect(front.position.z).toBeGreaterThan(0);
    expect(rear.position.z).toBeLessThan(0);
    const tyre = front.children[0]!.children[0] as Mesh;
    expect(tyre).toBeInstanceOf(Mesh);
    const tyres: Mesh[] = [];
    scene.traverse((node) => {
      if (node instanceof Mesh && node.material === tyre.material) tyres.push(node);
    });
    expect(tyres).toEqual([tyre, rear.children[0]!.children[0]]);
  });

  it('a model missing a wheel node fails before adding a physics body', async () => {
    const { scene } = await load('vehicle.car01');
    scene.getObjectByName('wheel_RR')!.removeFromParent();
    const p = new RapierPhysics();
    await p.init();
    open.push(p);
    const bodies = p.bodyCount;
    const vehicles = p.vehicleCount;
    expect(() => new Vehicle(p, 'sedan', { model: scene })).toThrow(/wheel_RR/);
    expect(p.bodyCount).toBe(bodies);
    expect(p.vehicleCount).toBe(vehicles);
  });

  it('disposing either of two clones preserves borrowed resources and frees its own brake material', async () => {
    const { scene } = await load('vehicle.car01');
    const borrowedDisposed = vi.fn();
    const sourceGeometries = new Set<BufferGeometry>();
    scene.traverse((node) => {
      if (node instanceof Mesh) {
        sourceGeometries.add(node.geometry);
        node.geometry.addEventListener('dispose', borrowedDisposed);
        (node.material as MeshStandardMaterial).addEventListener('dispose', borrowedDisposed);
      }
    });
    const p = new RapierPhysics();
    await p.init();
    open.push(p);
    const cars = [new Vehicle(p, 'sedan', { model: scene }), new Vehicle(p, 'sedan', { model: scene })];
    const brakeMaterials = cars.map((car) => {
      let brakeMaterial: MeshStandardMaterial | undefined;
      car.object3D!.traverse((node) => {
        if (!(node instanceof Mesh)) return;
        expect(sourceGeometries.has(node.geometry)).toBe(true);
        const material = node.material as MeshStandardMaterial;
        if (material.name === 'mat_brake_light') brakeMaterial = material;
      });
      expect(brakeMaterial).toBeDefined();
      return brakeMaterial!;
    });
    expect(brakeMaterials[0]).not.toBe(brakeMaterials[1]);
    const brakeDisposals = brakeMaterials.map((material) => {
      const disposed = vi.fn();
      material.addEventListener('dispose', disposed);
      return disposed;
    });
    cars[0]!.dispose();
    expect(p.bodyCount).toBe(1);
    expect(borrowedDisposed).not.toHaveBeenCalled();
    expect(brakeDisposals[0]).toHaveBeenCalledTimes(1);
    expect(brakeDisposals[1]).not.toHaveBeenCalled();
    cars[1]!.dispose();
    expect(p.bodyCount).toBe(0);
    expect(borrowedDisposed).not.toHaveBeenCalled();
    expect(brakeDisposals[1]).toHaveBeenCalledTimes(1);
  });
});
