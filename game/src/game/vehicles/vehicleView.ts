import {
  BoxGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  type Material,
  type Object3D,
} from 'three';
import type { CenteredWheelView } from '../components';
import { WHEEL_NAMES, wheelConnection, type VehicleDef } from './defs';

/**
 * Placeholder vehicle model built from boxes and cylinders, until T0018's generated
 * glTF vehicles replace it. Follows the asset convention: origin on the ground between
 * the axles, front faces +Z, wheel nodes named wheel_FL/FR/RL/RR.
 *
 * Each wheel is a pivot (suspension travel + steering) holding a spinner (rolling).
 */
const shared = {
  glass: new MeshStandardMaterial({ color: 0x2c3e52, roughness: 0.12, metalness: 0.3 }),
  tyre: new MeshStandardMaterial({ color: 0x151515, roughness: 0.92 }),
  rim: new MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.35, metalness: 0.3 }),
  trim: new MeshStandardMaterial({ color: 0x222326, roughness: 0.6 }),
  head: new MeshStandardMaterial({ color: 0xfff6d8, emissive: 0xfff2c0, emissiveIntensity: 0.6 }),
  white: new MeshStandardMaterial({ color: 0xf4f4f4, roughness: 0.4, metalness: 0.1 }),
  red: new MeshStandardMaterial({ color: 0xff2030, emissive: 0xff1020, emissiveIntensity: 1.4 }),
  blue: new MeshStandardMaterial({ color: 0x2050ff, emissive: 0x1040ff, emissiveIntensity: 1.4 }),
};
const paints = new Map<number, MeshStandardMaterial>();
const CENTERED_WHEEL_NAMES = ['visual_wheel_front', 'visual_wheel_rear'];

function paint(color: number): MeshStandardMaterial {
  let m = paints.get(color);
  // Low metalness: there is no environment map yet, and metallic paint renders near-black without one.
  if (!m) paints.set(color, (m = new MeshStandardMaterial({ color, roughness: 0.38, metalness: 0.15 })));
  return m;
}

function box(w: number, h: number, d: number, mat: Material, x = 0, y = 0, z = 0): Mesh {
  const m = new Mesh(new BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export interface VehicleViewParts {
  root: Object3D;
  wheelPivots: Object3D[];
  wheelSpinners: Object3D[];
  mounts: { x: number; y: number; z: number }[];
  centeredWheels?: (CenteredWheelView | undefined)[];
  /** Procedural geometry belongs to this view. Cloned glTF views borrow geometry. */
  ownsGeometry: boolean;
  /** Per-vehicle tail-light material, so brake lights light up on this car only. */
  brakeLights: MeshStandardMaterial | null;
}

export function disposeVehicleView({ root, ownsGeometry, brakeLights }: VehicleViewParts): void {
  root.removeFromParent();
  if (ownsGeometry) {
    root.traverse((node) => {
      if (node instanceof Mesh) node.geometry.dispose();
    });
  }
  brakeLights?.dispose();
}

export function vehicleView(def: VehicleDef): VehicleViewParts {
  const root = new Group();
  root.name = `vehicle.${def.id}`;
  const body = paint(def.color);
  const { length: L, width: W, height: H, groundClearance: gc } = def;

  // Lower body and cabin proportions per style.
  const van = def.style === 'van';
  const lowerH = van ? H * 0.5 : H * 0.42;
  const cabinH = H - lowerH;
  const cabinL = van ? L * 0.78 : def.style === 'sports' ? L * 0.4 : L * 0.5;
  const cabinZ = van ? -L * 0.08 : def.style === 'sports' ? -L * 0.06 : -L * 0.04;

  if (def.style === 'bike') return finishView(root, def, buildBike(root, def, body));
  if (def.style === 'truck') return finishView(root, def, buildTruck(root, def, body));

  root.add(box(W, lowerH, L, body, 0, gc + lowerH / 2, 0));
  const cabin = box(W * 0.9, cabinH, cabinL, body, 0, gc + lowerH + cabinH / 2, cabinZ);
  root.add(cabin);
  // Glass band around the cabin.
  root.add(box(W * 0.92, cabinH * 0.55, cabinL * 1.01, shared.glass, 0, gc + lowerH + cabinH * 0.48, cabinZ));
  // Bumpers.
  root.add(box(W * 1.01, 0.18, 0.12, shared.trim, 0, gc + 0.15, L / 2));
  root.add(box(W * 1.01, 0.18, 0.12, shared.trim, 0, gc + 0.15, -L / 2));
  // Headlights (front, +Z) and tail lights (rear).
  const lightY = gc + lowerH * 0.7;
  for (const s of [1, -1]) {
    root.add(box(W * 0.2, 0.12, 0.05, shared.head, s * W * 0.33, lightY, L / 2 + 0.01));
  }
  const brakeLights = new MeshStandardMaterial({
    name: 'mat_brake_light',
    color: 0x8a0d12,
    emissive: 0xff1a1a,
    emissiveIntensity: 0.25,
  });
  for (const s of [1, -1]) {
    root.add(box(W * 0.22, 0.12, 0.05, brakeLights, s * W * 0.33, lightY, -L / 2 - 0.01));
  }
  if (def.style === 'police') {
    // Two-tone doors and a light bar.
    root.add(box(W * 1.005, lowerH * 0.6, L * 0.42, shared.white, 0, gc + lowerH * 0.55, -L * 0.02));
    root.add(box(W * 0.3, 0.12, 0.3, shared.red, W * 0.18, gc + H + 0.06, cabinZ));
    root.add(box(W * 0.3, 0.12, 0.3, shared.blue, -W * 0.18, gc + H + 0.06, cabinZ));
  }
  if (def.style === 'sports') {
    root.add(box(W * 0.9, 0.06, 0.32, shared.trim, 0, gc + lowerH + 0.22, -L / 2 + 0.2)); // spoiler
  }

  return finishView(root, def, brakeLights);
}

function addLights(
  root: Group,
  def: VehicleDef,
  y: number,
  spread: number,
  z: number,
  w: number,
): MeshStandardMaterial {
  const brakeLights = new MeshStandardMaterial({
    name: 'mat_brake_light',
    color: 0x8a0d12,
    emissive: 0xff1a1a,
    emissiveIntensity: 0.25,
  });
  for (const s of [1, -1]) {
    root.add(box(w, 0.12, 0.05, shared.head, s * spread, y, z + 0.01));
    root.add(box(w, 0.12, 0.05, brakeLights, s * spread, y, -z - 0.01));
  }
  void def;
  return brakeLights;
}

/** Motorbike: frame, tank, seat, handlebar, fork and engine block between the two wheels. */
function buildBike(root: Group, def: VehicleDef, body: Material): MeshStandardMaterial {
  const { length: L, groundClearance: gc } = def;
  root.add(box(0.2, 0.22, L * 0.55, shared.trim, 0, gc + 0.2, 0)); // frame + engine
  root.add(box(0.3, 0.26, 0.6, body, 0, gc + 0.5, 0.3)); // tank
  root.add(box(0.28, 0.1, 0.65, shared.trim, 0, gc + 0.5, -0.4)); // seat
  root.add(box(0.1, 0.5, 0.12, shared.trim, 0, gc + 0.45, L / 2 - 0.35)); // fork
  root.add(box(0.7, 0.06, 0.06, shared.trim, 0, gc + 0.82, L / 2 - 0.4)); // handlebar
  root.add(box(0.26, 0.2, 0.16, shared.glass, 0, gc + 0.72, L / 2 - 0.25)); // fairing
  root.add(box(0.3, 0.1, 0.4, body, 0, gc + 0.45, -L / 2 + 0.3)); // tail
  return addLights(root, def, gc + 0.6, 0.1, L / 2 - 0.12, 0.1);
}

/** Box truck: cab with a windscreen band, chassis rail, and a tall cargo box. */
function buildTruck(root: Group, def: VehicleDef, body: Material): MeshStandardMaterial {
  const { length: L, width: W, height: H, groundClearance: gc } = def;
  const cabL = L * 0.28;
  root.add(box(W * 0.95, 0.35, L, shared.trim, 0, gc + 0.2, 0)); // chassis
  root.add(box(W, H * 0.62, cabL, body, 0, gc + 0.4 + (H * 0.62) / 2, L / 2 - cabL / 2)); // cab
  root.add(box(W * 1.01, H * 0.2, cabL * 0.5, shared.glass, 0, gc + 0.4 + H * 0.4, L / 2 - cabL * 0.25)); // glass
  root.add(
    box(W, H - gc - 0.4, L - cabL - 0.15, shared.white, 0, gc + 0.4 + (H - gc - 0.4) / 2, -cabL / 2 - 0.07),
  ); // cargo
  root.add(box(W * 1.02, 0.25, 0.2, shared.trim, 0, gc + 0.3, L / 2)); // front bumper
  root.add(box(W * 1.02, 0.25, 0.2, shared.trim, 0, gc + 0.3, -L / 2)); // rear bumper
  return addLights(root, def, gc + 0.6, W * 0.36, L / 2, W * 0.2);
}

function finishView(root: Group, def: VehicleDef, brakeLights: MeshStandardMaterial): VehicleViewParts {
  // Wheels.
  const wheelPivots: Object3D[] = [];
  const wheelSpinners: Object3D[] = [];
  const mounts: { x: number; y: number; z: number }[] = [];
  const bike = def.style === 'bike';
  for (let i = 0; i < 4; i++) {
    const m = wheelConnection(def, i);
    mounts.push(m);
    const pivot = new Group();
    pivot.name = WHEEL_NAMES[i]!;
    pivot.position.set(m.x, m.y - def.suspension.restLength, m.z);
    const spinner = new Group();
    if (!bike) addWheelMeshes(spinner, def);
    pivot.add(spinner);
    root.add(pivot);
    wheelPivots.push(pivot);
    wheelSpinners.push(spinner);
  }

  const parts: VehicleViewParts = {
    root,
    wheelPivots,
    wheelSpinners,
    mounts,
    brakeLights,
    ownsGeometry: true,
  };
  if (bike) {
    parts.centeredWheels = CENTERED_WHEEL_NAMES.map((name, axle) => {
      const m = mounts[axle * 2]!;
      const pivot = new Group();
      pivot.name = name;
      pivot.position.set(0, m.y - def.suspension.restLength, m.z);
      const spinner = new Group();
      addWheelMeshes(spinner, def);
      pivot.add(spinner);
      root.add(pivot);
      return { pivot, spinner };
    });
  }
  return parts;
}

function addWheelMeshes(spinner: Group, def: VehicleDef): void {
  const r = def.wheelRadius;
  const tyre = new Mesh(new CylinderGeometry(r, r, def.wheelWidth, 18), shared.tyre);
  tyre.rotation.z = Math.PI / 2; // cylinder axis along X (the axle)
  tyre.castShadow = true;
  const rim = new Mesh(new CylinderGeometry(r * 0.62, r * 0.62, def.wheelWidth + 0.02, 10), shared.rim);
  rim.rotation.z = Math.PI / 2;
  // A spoke bar so the wheel visibly turns.
  const spoke = new Mesh(new BoxGeometry(def.wheelWidth + 0.03, r * 1.1, r * 0.18), shared.trim);
  spinner.add(tyre, rim, spoke);
}

/**
 * Use a loaded glTF vehicle (see tools/export-vehicles.mjs) instead of the code-built model.
 * The file must contain nodes wheel_FL/FR/RL/RR, each holding its spinning part as the first
 * child. Throws a clear error if a wheel node is missing. The returned root is a clone, so one
 * loaded scene can serve many cars. Geometry and ordinary materials are borrowed.
 */
export function vehicleViewFromModel(model: Object3D, def: VehicleDef): VehicleViewParts {
  const root = model.clone(true);
  root.name = `vehicle.${def.id}`;
  const wheelPivots: Object3D[] = [];
  const wheelSpinners: Object3D[] = [];
  const mounts: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const name = WHEEL_NAMES[i]!;
    const pivot = root.getObjectByName(name);
    if (!pivot) throw new Error(`vehicle model for '${def.id}' has no node '${name}'`);
    wheelPivots.push(pivot);
    wheelSpinners.push(pivot.children[0] ?? pivot);
    mounts.push(wheelConnection(def, i));
  }
  // Each car gets its own brake-light material so only it lights up.
  let brakeLights: MeshStandardMaterial | null = null;
  root.traverse((o) => {
    const m = (o as Mesh).material as MeshStandardMaterial | undefined;
    if (m && m.name === 'mat_brake_light') (o as Mesh).material = brakeLights ??= m.clone();
  });
  const parts: VehicleViewParts = {
    root,
    wheelPivots,
    wheelSpinners,
    mounts,
    brakeLights,
    ownsGeometry: false,
  };
  if (def.style === 'bike') {
    parts.centeredWheels = CENTERED_WHEEL_NAMES.map((name) => {
      const pivot = root.getObjectByName(name);
      const spinner = pivot?.children[0];
      return pivot && spinner ? { pivot, spinner } : undefined;
    });
  }
  return parts;
}
