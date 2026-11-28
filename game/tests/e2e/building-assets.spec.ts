import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import type * as Three from 'three';
import type { GLTFLoader as Loader } from 'three/addons/loaders/GLTFLoader.js';

const threeRoot = join(dirname(createRequire(import.meta.url).resolve('three')), '..');

test('the production build serves UV-mapped building models usable in WebGL', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  // Serve the installed Three.js modules to the test page. GLBs and the asset
  // manifest still come from the production build, through Vite preview.
  await page.route('**/__building_test__/**', async (route) => {
    const path = new URL(route.request().url()).pathname.split('/__building_test__/')[1]!;
    if (path === '') {
      await route.fulfill({
        contentType: 'text/html',
        body: '<script type="importmap">{"imports":{"three":"./build/three.module.js"}}</script>',
      });
    } else if (/^(build|examples\/jsm)\/[a-zA-Z0-9_/.-]+\.js$/.test(path) && !path.includes('..')) {
      await route.fulfill({ contentType: 'text/javascript', path: join(threeRoot, path) });
    } else {
      await route.abort();
    }
  });
  await page.goto('/__building_test__/');

  const buildings = await page.evaluate(async () => {
    const threeUrl = './build/three.module.js';
    const loaderUrl = './examples/jsm/loaders/GLTFLoader.js';
    const THREE: typeof Three = await import(threeUrl);
    const { GLTFLoader }: { GLTFLoader: typeof Loader } = await import(loaderUrl);
    const response = await fetch('../assets/manifest.json');
    if (!response.ok) throw new Error(`Manifest HTTP ${response.status}`);
    const { assets } = (await response.json()) as {
      assets: Record<string, { url: string; bytes: number; triangles: number; meta: { style: string } }>;
    };

    const loader = new GLTFLoader();
    const renderer = new THREE.WebGLRenderer();
    const size = 96;
    const target = new THREE.WebGLRenderTarget(size, size);
    const pixels = new Uint8Array(size * size * 4);
    renderer.setRenderTarget(target);
    const results = [];
    for (const [id, entry] of Object.entries(assets)) {
      if (!id.startsWith('building.')) continue;
      const url = new URL(`../${entry.url}`, location.href);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${id}: HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength !== entry.bytes || bytes.byteLength >= 200_000)
        throw new Error(`${id}: invalid size`);
      const { scene } = await loader.parseAsync(bytes, new URL('.', url).href);
      const mesh = scene.children[0] as Three.Mesh<Three.BufferGeometry, Three.MeshStandardMaterial>;
      const { geometry, material } = mesh;
      const map = material.map;
      const image = map?.image;
      if (
        !map ||
        !(image instanceof ImageBitmap || image instanceof HTMLImageElement) ||
        image.width !== 256 ||
        image.height !== 128 ||
        map.flipY
      ) {
        throw new Error(`${id}: missing or misoriented image`);
      }
      const pos = geometry.getAttribute('position');
      const uv = geometry.getAttribute('uv');
      const normals = geometry.getAttribute('normal');
      if (uv.count !== pos.count || geometry.index?.count !== 3 * entry.triangles) {
        throw new Error(`${id}: invalid mesh attributes`);
      }
      // Every vertical face maps +Y toward the top of the PNG, including gable ends.
      const index = geometry.index!;
      for (let i = 0; i < index.count; i += 3) {
        const vertices = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
        for (const a of vertices) {
          if (!(uv.getX(a) > 0 && uv.getX(a) < 1 && uv.getY(a) > 0 && uv.getY(a) < 1)) {
            throw new Error(`${id}: UV outside atlas`);
          }
          for (const b of vertices) {
            if (normals.getY(a) === 0 && pos.getY(a) > pos.getY(b) && uv.getY(a) >= uv.getY(b)) {
              throw new Error(`${id}: inverted vertical UVs`);
            }
          }
        }
      }

      const bounds = new THREE.Box3().setFromObject(mesh);
      if (bounds.min.y !== 0 || mesh.userData.style !== entry.meta.style) {
        throw new Error(`${id}: invalid placement metadata`);
      }
      const center = bounds.getCenter(new THREE.Vector3());
      const half = bounds.getSize(new THREE.Vector3()).length() / 2;
      const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, half * 5);
      camera.position.copy(center).add(new THREE.Vector3(1, 0.6, 2).normalize().multiplyScalar(half * 3));
      camera.lookAt(center);
      scene.add(new THREE.HemisphereLight(0xffffff, 0xb4a49e, 2));
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
      const colors = new Set<number>();
      let painted = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const rgb = (pixels[i]! << 16) | (pixels[i + 1]! << 8) | pixels[i + 2]!;
        if (rgb) {
          colors.add(rgb);
          painted++;
        }
      }
      if (painted < 200 || colors.size < 12) throw new Error(`${id}: textured rendering missing`);
      results.push({ id, bytes: bytes.byteLength, triangles: entry.triangles });
      geometry.dispose();
      material.dispose();
      if (image instanceof ImageBitmap) image.close();
      map.dispose();
    }
    target.dispose();
    renderer.dispose();
    return results;
  });

  expect(buildings.length).toBeGreaterThanOrEqual(10);
  expect(errors).toEqual([]);
});
