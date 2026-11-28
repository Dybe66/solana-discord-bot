import { deflateSync } from 'node:zlib';
import { chartSeries } from './timeline.js';

const WIDTH = 840;
const HEIGHT = 390;
const DAY = 86400000;
const INK = {
  background: [21, 27, 39], grid: [51, 63, 83], text: [194, 211, 231],
  zero: [119, 135, 155], profit: [78, 227, 163], loss: [255, 122, 136],
};

// 3 × 5-pixel glyphs for axis labels. The chart has no external font dependency.
const GLYPHS = {
  '0': [7, 5, 5, 5, 7], '1': [2, 6, 2, 2, 7], '2': [7, 1, 7, 4, 7],
  '3': [7, 1, 7, 1, 7], '4': [5, 5, 7, 1, 1], '5': [7, 4, 7, 1, 7],
  '6': [7, 4, 7, 5, 7], '7': [7, 1, 2, 2, 2], '8': [7, 5, 7, 5, 7],
  '9': [7, 5, 7, 1, 7], '-': [0, 0, 7, 0, 0], ',': [0, 0, 0, 2, 4],
  ':': [0, 2, 0, 2, 0], '/': [1, 1, 2, 4, 4], ' ': [0, 0, 0, 0, 0],
  S: [7, 4, 7, 1, 7], O: [7, 5, 5, 5, 7], L: [4, 4, 4, 4, 7],
  U: [5, 5, 5, 5, 7], T: [7, 2, 2, 2, 2], C: [7, 4, 4, 4, 7],
};

function pngChunk(type, data) {
  const name = Buffer.from(type);
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length);
  name.copy(result, 4);
  data.copy(result, 8);
  let crc = 0xffffffff;
  for (const byte of result.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, result.length - 4);
  return result;
}

function chartCanvas() {
  // Every scanline starts with the PNG filter byte 0.
  const stride = WIDTH * 3 + 1;
  const scanlines = Buffer.alloc(stride * HEIGHT);
  const background = Buffer.from(INK.background);
  for (let y = 0; y < HEIGHT; y++) scanlines.fill(background, y * stride + 1, (y + 1) * stride);

  function pixel(x, y, color) {
    if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT) return;
    const index = y * stride + 1 + x * 3;
    scanlines[index] = color[0];
    scanlines[index + 1] = color[1];
    scanlines[index + 2] = color[2];
  }
  return {
    line(x1, y1, x2, y2, color, width = 1) {
      // The axes and cumulative step segments are always horizontal or vertical.
      const pad = Math.floor(width / 2);
      for (let y = Math.min(y1, y2) - pad; y <= Math.max(y1, y2) + pad; y++) {
        for (let x = Math.min(x1, x2) - pad; x <= Math.max(x1, x2) + pad; x++) pixel(x, y, color);
      }
    },
    label(text, x, y) {
      for (const [index, char] of [...text].entries()) {
        const glyph = GLYPHS[char];
        if (!glyph) continue;
        for (const [row, mask] of glyph.entries()) {
          for (let col = 0; col < 3; col++) {
            if (!(mask & (4 >> col))) continue;
            const left = x + index * 8 + col * 2;
            const top = y + row * 2;
            pixel(left, top, INK.text);
            pixel(left + 1, top, INK.text);
            pixel(left, top + 1, INK.text);
            pixel(left + 1, top + 1, INK.text);
          }
        }
      }
    },
    png() {
      const header = Buffer.alloc(13);
      header.writeUInt32BE(WIDTH, 0);
      header.writeUInt32BE(HEIGHT, 4);
      header[8] = 8; // 8-bit RGB channels.
      header[9] = 2;
      return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', header),
        pngChunk('IDAT', deflateSync(scanlines)),
        pngChunk('IEND', Buffer.alloc(0)),
      ]);
    },
  };
}

function solAxis(values) {
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  if (min === max) return [-0.01, -0.005, 0, 0.005, 0.01];
  const target = (max - min) / 4;
  const power = 10 ** Math.floor(Math.log10(target));
  const step = Math.max(1e-9, power * [1, 2, 5, 10].find(size => size * power >= target));
  const low = Math.floor(min / step);
  const high = Math.ceil(max / step);
  return Array.from({ length: high - low + 1 }, (_, index) => (low + index) * step);
}

function timeLabel(time, span) {
  const iso = new Date(time).toISOString();
  return span < DAY ? iso.slice(11, 16) : `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

export function renderChart(totals, now) {
  const samples = chartSeries(totals, now).map(([at, amount]) => [at, Number(amount) / 1e9]);
  const end = samples.at(-1)[0];
  const start = Math.min(samples[0][0], end - 30 * 60000);
  const span = end - start;
  const ticks = solAxis(samples.map(([, value]) => value));
  const min = ticks[0];
  const max = ticks.at(-1);
  const number = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 9, useGrouping: false });
  const labels = ticks.map(value => number.format(value));
  const left = Math.max(44, 16 + Math.max(...labels.map(label => label.length)) * 8);
  const right = WIDTH - 32;
  const top = 38;
  const bottom = HEIGHT - 47;
  const x = at => Math.round(left + (at - start) / span * (right - left));
  const y = amount => Math.round(bottom - (amount - min) / (max - min) * (bottom - top));
  const { line, label, png } = chartCanvas();
  label('SOL', left, 15);
  label('UTC', right - 22, HEIGHT - 20);
  for (const [index, tick] of ticks.entries()) {
    const yy = y(tick);
    line(left, yy, right, yy, tick === 0 ? INK.zero : INK.grid);
    label(labels[index], left - labels[index].length * 8 - 8, yy - 5);
  }
  for (let index = 0; index <= 4; index++) {
    const at = start + span * index / 4;
    const xx = x(at);
    const text = timeLabel(at, span);
    line(xx, top, xx, bottom, INK.grid);
    label(text, xx - text.length * 4, bottom + 11);
  }
  const color = value => value > 0 ? INK.profit : value < 0 ? INK.loss : INK.zero;
  for (let index = 1; index < samples.length; index++) {
    const [before, previous] = samples[index - 1];
    const [after, current] = samples[index];
    const nextX = x(after);
    line(x(before), y(previous), nextX, y(previous), color(previous), 3);
    if (previous === current) continue;
    const crossesZero = (previous < 0 && current > 0) || (previous > 0 && current < 0);
    if (crossesZero) {
      line(nextX, y(previous), nextX, y(0), color(previous), 3);
      line(nextX, y(0), nextX, y(current), color(current), 3);
    } else {
      line(nextX, y(previous), nextX, y(current), color(current || previous), 3);
    }
  }
  return png();
}
