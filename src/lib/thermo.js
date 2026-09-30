/* 简化的大气热力学：用于"气块法"温度-高度廓线图 */

export const G = 9.81, CP = 1005, RD = 287, LV = 2.5e6, EPS = 0.622;

/** 饱和水汽压 (hPa)，Magnus 公式 */
export const esat = (T) => 6.112 * Math.exp((17.67 * T) / (T + 243.5));

/** 标准大气压随高度 (km) */
export const pressure = (z) => 1013.25 * Math.exp(-z / 8.0);

/** 湿绝热递减率 (K/km) */
export function moistLapse(T, p) {
  const Tk = T + 273.15;
  const es = esat(T);
  const rs = (EPS * es) / (p - es);
  const num = G * (1 + (LV * rs) / (RD * Tk));
  const den = CP + (LV * LV * rs * EPS) / (RD * Tk * Tk);
  return (num / den) * 1000;
}

/**
 * 气块抬升廓线
 * 未饱和：干绝热 9.8 K/km，露点约 1.8 K/km 下降
 * 饱和后：湿绝热
 */
export function parcelProfile(T0, Td0, zTop = 8, dz = 0.02) {
  const out = [];
  let T = T0, Td = Td0, sat = false, lcl = null;
  for (let z = 0; z <= zTop + 1e-6; z += dz) {
    out.push({ z, T, Td: sat ? T : Td, sat });
    if (!sat) {
      T -= 9.8 * dz;
      Td -= 1.8 * dz;
      if (T <= Td) { sat = true; lcl = z + dz; Td = T; }
    } else {
      T -= moistLapse(T, pressure(z)) * dz;
    }
  }
  return { pts: out, lcl };
}

/** 相对湿度 (%) */
export const rh = (T, Td) => Math.min(100, (100 * esat(Td)) / esat(T));
