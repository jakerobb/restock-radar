import { derived } from '../test/fixtures';
import { cameraMbps, classMbps } from './cameraBitrate';
import { retentionDays } from './nvrStorage';

const metric = (name: string, value: number) => ({ name, value, unit: '', at_least: false, raw: '' });
const cam = (...m: [string, number][]) => derived({ metrics: m.map(([n, v]) => metric(n, v)) });

describe('cameraMbps', () => {
  it('takes the rate of the resolution class', () => {
    expect([2, 4, 8].map((mp) => cameraMbps(cam(['camera_megapixels', mp])))).toEqual([
      classMbps('hd'),
      classMbps('2k'),
      classMbps('4k'),
    ]);
  });
  it('gives the days UniFi’s capacity calculator does', () => {
    expect((['hd', '2k', '4k'] as const).map((c) => Math.round(retentionDays(12, classMbps(c))))).toEqual([
      600, 400, 185,
    ]);
  });
  it('scales up past a 4K sensor, and by the number of sensors', () => {
    expect(cameraMbps(cam(['camera_megapixels', 16]))).toBeCloseTo(classMbps('4k') * (16 / 8.3));
    expect(cameraMbps(cam(['camera_megapixels', 8], ['camera_sensors', 4]))).toBe(4 * classMbps('4k'));
  });
  it('uses a bitrate the camera is given over the class’s, and is null with no resolution', () => {
    expect(cameraMbps(cam(['camera_megapixels', 8], ['camera_bitrate_mbps', 20]))).toBe(20);
    expect(cameraMbps(cam())).toBeNull();
  });
});
