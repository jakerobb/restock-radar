import type { Derived } from '../api/types';
import { cameraClass, type CameraClass } from './nvrChecks';

/**
 * What a camera records in a day, in GB, continuously, in high quality and with Super Encoding, by resolution class (one
 * sensor). They are what UniFi's capacity calculator (ui.com/cloud-gateways/resource-calculator) went by in December 2026,
 * worked out from the days it gives: 12 TB held one HD camera for 600 days, a 2K one for 400 and a 4K one for 185. What a
 * camera really records depends on its scene, its frame rate and its settings.
 */
const CLASS_GB_A_DAY: Record<CameraClass, number> = { hd: 20, '2k': 30, '4k': 65 };

/** The rate of a class in Mbps. */
export const classMbps = (c: CameraClass): number => (CLASS_GB_A_DAY[c] * 8000) / 86400;

/** What to say beside anything worked out from those: a camera without Super Encoding can record about twice as much. */
export const ENCODING_NOTE = 'That is with Super Encoding on; without it, footage may last only half as long.';

const metric = (d: Derived | null, n: string): number | null => {
  const v = d?.metrics.find((m) => m.name === n)?.value;
  return typeof v === 'number' && v > 0 ? v : null;
};

/** Megapixels a "4K" sensor has, the size the 4K class rate is for. */
const SENSOR_4K_MP = 8.3;

/**
 * A camera's bitrate in Mbps, null when its resolution isn't known. It is the class rate for its sensor's resolution
 * (more than 4K's 8.3 MP scales it up) times the number of sensors, each of which is a stream. A bitrate stated for
 * the camera itself (the `camera_bitrate_mbps` metric, which a spec override can add) is used as it stands.
 */
export function cameraMbps(d: Derived | null): number | null {
  const stated = metric(d, 'camera_bitrate_mbps');
  if (stated !== null) {
    return stated;
  }
  const mp = metric(d, 'camera_megapixels');
  if (mp === null) {
    return null;
  }
  const sensors = metric(d, 'camera_sensors') ?? 1;
  return classMbps(cameraClass(mp)) * Math.max(1, mp / SENSOR_4K_MP) * sensors;
}
