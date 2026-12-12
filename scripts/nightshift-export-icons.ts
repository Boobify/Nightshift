#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a small build-time file generator.
// Renders the Nightshift app icons from assets/nightshift/icon.svg. `--check` fails when a
// committed output differs from a fresh render.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import sharp from "sharp";

import { DEVELOPMENT_PUBLIC_ICON_OVERRIDES } from "./lib/brand-assets.ts";

export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;
const PNG_SIZES = [16, 32, 180, 192, 512, 1024] as const;
const SOURCE = "assets/nightshift/icon.svg";
const ICO = "assets/nightshift/icon.ico";

/** An ICO container holding each PNG as-is (Vista and later read PNG entries). */
export function encodeIco(images: ReadonlyArray<{ size: number; png: Buffer }>): Buffer {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  for (const [index, { size, png }] of images.entries()) {
    const entry = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

// Rendering at the target density keeps small sizes crisp instead of downscaling a large raster.
const render = (svg: Buffer, size: number) =>
  sharp(svg, { density: (72 * size) / 256 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();

/** Every generated file by repo-relative path. */
export async function renderOutputs(repoRoot: string): Promise<Map<string, Buffer>> {
  const svg = await NodeFSP.readFile(NodePath.join(repoRoot, SOURCE));
  const outputs = new Map<string, Buffer>();
  for (const size of PNG_SIZES) {
    outputs.set(`assets/nightshift/icon-${size}.png`, await render(svg, size));
  }
  const icoImages = [];
  for (const size of ICO_SIZES) icoImages.push({ size, png: await render(svg, size) });
  outputs.set(ICO, encodeIco(icoImages));
  for (const { sourceRelativePath, targetRelativePath } of DEVELOPMENT_PUBLIC_ICON_OVERRIDES) {
    const source = outputs.get(sourceRelativePath);
    if (!source) throw new Error(`${sourceRelativePath} is not a Nightshift icon output.`);
    outputs.set(targetRelativePath, source);
  }
  return outputs;
}

export async function staleOutputs(repoRoot: string): Promise<string[]> {
  const stale: string[] = [];
  for (const [path, bytes] of await renderOutputs(repoRoot)) {
    const current = await NodeFSP.readFile(NodePath.join(repoRoot, path)).catch(() => null);
    if (!current?.equals(bytes)) stale.push(path);
  }
  return stale;
}

if (import.meta.main) {
  const repoRoot = NodePath.resolve(import.meta.dirname, "..");
  if (process.argv.includes("--check")) {
    const stale = await staleOutputs(repoRoot);
    if (stale.length > 0) {
      console.error(
        `Stale Nightshift icons (run node scripts/nightshift-export-icons.ts):\n${stale.join("\n")}`,
      );
      process.exit(1);
    }
    console.log("Nightshift icons are up to date.");
  } else {
    for (const [path, bytes] of await renderOutputs(repoRoot)) {
      await NodeFSP.writeFile(NodePath.join(repoRoot, path), bytes);
      console.log(`wrote ${path}`);
    }
  }
}
