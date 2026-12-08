// Shrinks a raw AI-generated .glb for the web: fewer triangles, smaller WebP textures, compressed geometry.
//   npm run optimize -- <input.glb> <name> [--tris 4000] [--tex 512]
// Writes client/public/models/<name>.glb
import { statSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, simplify, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';

const [input, name, ...rest] = process.argv.slice(2);
const flag = (key, fallback) => Number(rest[rest.indexOf(`--${key}`) + 1]) || fallback;
if (!input || !/^[a-z0-9_]+$/.test(name ?? '')) {
  console.error('usage: npm run optimize -- <input.glb> <name: a-z 0-9 _> [--tris 4000] [--tex 512]');
  process.exit(1);
}
const targetTris = flag('tris', 4000);
const texSize = flag('tex', 512);
const output = new URL(`../client/public/models/${name}.glb`, import.meta.url).pathname;

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
// Inputs may already be compressed (Tripo's `compress` option), so both decoders are registered.
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder, 'draco3d.decoder': await draco3d.createDecoderModule(),
});
const doc = await io.read(input);
// Output is always meshopt (the only decoder the game ships), so drop Draco if the input used it.
doc.getRoot().listExtensionsUsed().filter((e) => e.extensionName === 'KHR_draco_mesh_compression').forEach((e) => e.dispose());

const countTris = () => doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives())
  .reduce((n, p) => n + (p.getIndices() ?? p.getAttribute('POSITION')).getCount() / 3, 0);
const before = countTris();

await doc.transform(
  dedup(),
  weld(),
  // `error` caps how far the shape may drift (as a fraction of its size), so the target is a goal, not a promise.
  simplify({ simplifier: MeshoptSimplifier, ratio: Math.min(1, targetTris / before), error: 0.02 }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [texSize, texSize] }),
  prune(),
  meshopt({ encoder: MeshoptEncoder }),
);
await io.write(output, doc);

const mb = (path) => `${(statSync(path).size / 1e6).toFixed(2)} MB`;
console.log(`${name}: ${Math.round(before).toLocaleString()} -> ${Math.round(countTris()).toLocaleString()} triangles, ${mb(input)} -> ${mb(output)}`);
console.log(`saved ${output}`);
