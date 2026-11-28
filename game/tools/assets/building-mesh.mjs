import { Vector3 } from 'three';
import { atlasUV } from './building-atlas.mjs';

const QUAD_UV = [
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 0],
];

export function buildingMesh(spec) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const tiers = [];
  const roofRise = spec.roofRise ?? 0;

  function face(points, tile, uv = QUAD_UV) {
    const [a, b, c] = points.map((point) => new Vector3(...point));
    const normal = b.sub(a).cross(c.sub(a)).normalize().toArray();
    const first = positions.length / 3;
    for (const [i, point] of points.entries()) {
      positions.push(...point);
      normals.push(...normal);
      uvs.push(...atlasUV(tile, ...uv[i]));
    }
    for (let i = 1; i + 1 < points.length; i++) indices.push(first, first + i, first + i + 1);
  }

  function slab(x0, x1, z0, z1, bottom, top, tile) {
    for (const [[ax, az], [bx, bz]] of perimeter(x0, x1, z0, z1)) {
      face(
        [
          [ax, bottom, az],
          [bx, bottom, bz],
          [bx, top, bz],
          [ax, top, az],
        ],
        tile,
      );
    }
    horizontal(x0, x1, z0, z1, bottom, tile, false);
    horizontal(x0, x1, z0, z1, top, tile);
  }

  function horizontal(x0, x1, z0, z1, y, tile, up = true) {
    if (x0 === x1 || z0 === z1) return;
    const points = [
      [x0, y, z1],
      [x1, y, z1],
      [x1, y, z0],
      [x0, y, z0],
    ];
    face(up ? points : points.reverse(), tile);
  }

  function ring(x, z, innerX, innerZ, y, tile, up = true) {
    horizontal(-x, x, -z, -innerZ, y, tile, up);
    horizontal(-x, x, innerZ, z, y, tile, up);
    horizontal(-x, -innerX, -innerZ, innerZ, y, tile, up);
    horizontal(innerX, x, -innerZ, innerZ, y, tile, up);
  }

  let y = 0;
  for (const [tierIndex, [width, depth, floors]] of spec.tiers.entries()) {
    const x = width / 2;
    const z = depth / 2;
    const bottom = y;
    for (let floor = 0; floor < floors; floor++) {
      const ground = y === 0;
      const height = ground ? spec.groundHeight : spec.floorHeight;
      for (const [side, [[ax, az], [bx, bz]]] of perimeter(-x, x, -z, z).entries()) {
        const bays = Math.max(
          1,
          Math.round(Math.hypot(bx - ax, bz - az) / (spec.entry === 'loading' ? 6 : 3.4)),
        );
        for (let bay = 0; bay < bays; bay++) {
          const start = bay / bays;
          const end = (bay + 1) / bays;
          const px = ax + (bx - ax) * start;
          const pz = az + (bz - az) * start;
          const qx = ax + (bx - ax) * end;
          const qz = az + (bz - az) * end;
          let tile = spec.finish === 'glass' ? 'ribbon' : 'window';
          if (spec.entry === 'loading' && side !== 0 && bay % 2 === 0) tile = 'wall';
          if (ground && side === 0 && (spec.entry === 'shop' || bay === Math.floor(bays / 2)))
            tile = spec.entry;
          face(
            [
              [px, y, pz],
              [qx, y, qz],
              [qx, y + height, qz],
              [px, y + height, pz],
            ],
            tile,
          );
        }
      }

      // Front-facing trim projects from the facade. The slab intersections are inside the building.
      if (ground && spec.detail === 'awning') {
        slab(-x * 0.85, x * 0.85, z - 0.08, z + 0.95, y + height * 0.68, y + height * 0.77, 'trim');
      } else if (!ground && spec.detail === 'balconies') {
        slab(-x * 0.82, x * 0.82, z - 0.06, z + 0.7, y + 0.51, y + 0.69, 'trim');
      }
      y += height;
    }
    if (spec.detail === 'bands') {
      const ox = x + 0.12;
      const oz = z + 0.12;
      const low = y - 0.21;
      for (const [[ax, az], [bx, bz]] of perimeter(-ox, ox, -oz, oz)) {
        face(
          [
            [ax, low, az],
            [bx, low, bz],
            [bx, y, bz],
            [ax, y, az],
          ],
          'trim',
        );
      }
      ring(ox, oz, x, z, low, 'trim', false);
      ring(ox, oz, x, z, y, 'trim');
    }
    tiers.push({ width, depth, bottom, top: y });
    const next = spec.tiers[tierIndex + 1];
    if (next) {
      ring(x, z, next[0] / 2, next[1] / 2, y, 'roof');
    } else if (roofRise > 0) {
      pitchedRoof(x, z, y);
    } else {
      horizontal(-x, x, -z, z, y, 'roof');
    }
  }
  horizontal(
    -tiers[0].width / 2,
    tiers[0].width / 2,
    -tiers[0].depth / 2,
    tiers[0].depth / 2,
    0,
    'wall',
    false,
  );

  function pitchedRoof(x, z, base) {
    const hip = spec.roofKind === 'hip';
    const alongX = x >= z;
    const halfRidge = hip ? Math.abs(x - z) : Math.max(x, z);
    for (const [[ax, az], [bx, bz]] of perimeter(-x, x, -z, z)) {
      const a = [ax, base, az];
      const b = [bx, base, bz];
      const ridgeAt = (px, pz) =>
        alongX
          ? [Math.sign(px) * halfRidge, base + roofRise, 0]
          : [0, base + roofRise, Math.sign(pz) * halfRidge];
      const r0 = ridgeAt(ax, az);
      const r1 = ridgeAt(bx, bz);
      if (r0.every((value, i) => value === r1[i])) {
        face([a, b, r0], hip ? 'roof' : 'wall', [
          [0, 1],
          [1, 1],
          [0.5, 0],
        ]);
      } else {
        const inset = hip ? (1 - halfRidge / Math.max(x, z)) / 2 : 0;
        face([a, b, r1, r0], 'roof', [
          [0, 1],
          [1, 1],
          [1 - inset, 0],
          [inset, 0],
        ]);
      }
    }
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    placement: {
      tiers,
      roofKind: spec.roofKind ?? 'flat',
      roofRise,
      groundHeight: spec.groundHeight,
      floorHeight: spec.floorHeight,
    },
  };
}

function perimeter(x0, x1, z0, z1) {
  const corners = [
    [x0, z1],
    [x1, z1],
    [x1, z0],
    [x0, z0],
  ];
  return corners.map((corner, i) => [corner, corners[(i + 1) % corners.length]]);
}
