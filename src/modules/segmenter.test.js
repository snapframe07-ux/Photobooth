import test from 'node:test';
import assert from 'node:assert/strict';
import { removeSolidBackground, floodFillRegion } from './segmenter.js';

function createSolidCanvas(width, height, bgColor, fgRect, fgColor) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inFg = fgRect && x >= fgRect.x && x < fgRect.x + fgRect.w && y >= fgRect.y && y < fgRect.y + fgRect.h;
      const [r, g, b, a] = inFg ? fgColor : bgColor;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  const imageData = { width, height, data };
  const ctx = {
    putImageData(imgData) {
      this.lastImageData = imgData;
    }
  };
  return { canvas: { width, height }, ctx, imageData };
}

test('removeSolidBackground clears solid corner background while preserving high-contrast foreground', () => {
  const { canvas, ctx, imageData } = createSolidCanvas(
    60,
    60,
    [240, 240, 240, 255],
    { x: 20, y: 20, w: 20, h: 20 },
    [220, 40, 40, 255]
  );

  const removed = removeSolidBackground(canvas, ctx, imageData, { threshold: 50, feather: 15 });

  assert.equal(removed, 60 * 60 - 20 * 20);
  // Corner pixel must be transparent
  assert.equal(imageData.data[3], 0);
  // Center foreground pixel must remain opaque
  const centerIdx = (30 * 60 + 30) * 4;
  assert.equal(imageData.data[centerIdx + 3], 255);
});

test('floodFillRegion detects enclosed interior slot without touching image edges', () => {
  const { imageData } = createSolidCanvas(
    40,
    40,
    [30, 30, 30, 255],
    { x: 10, y: 10, w: 20, h: 20 },
    [255, 255, 255, 255]
  );

  const startIdx = 20 * 40 + 20;
  const region = floodFillRegion(imageData.data, 40, 40, startIdx, 30);

  assert.equal(region.area, 400);
  assert.equal(region.touchesEdge, false);
  assert.equal(region.minX, 10);
  assert.equal(region.maxX, 29);
  assert.equal(region.minY, 10);
  assert.equal(region.maxY, 29);
});
