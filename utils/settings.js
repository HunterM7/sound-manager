/** Общие пределы громкости и ключ сайта для popup, фона и content-script. */

/**
 * @typedef {Object} SiteSettings
 * @property {number} volume - Коэффициент: 0 — тишина, 1 — 100%, не выше {@link MAX_VOLUME}.
 * @property {boolean} autoLevel - Включён ли автоуровень.
 */

/** @typedef {Object.<string, SiteSettings>} SiteSettingsMap Ключ — hostname без `www`. */

/** Коэффициент, если у сайта нет записи. 1 = 100%. */
export const DEFAULT_VOLUME = 1;

/** Потолок коэффициента. 3 = 300%. */
export const MAX_VOLUME = 3;

/**
 * Приводит значение к коэффициенту громкости.
 *
 * @param {*} value - Сырое значение громкости из хранилища или ползунка.
 *
 * @returns {number} От 0 до {@link MAX_VOLUME}. Нечисло — стандарт.
 */
export function clampVolume(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_VOLUME;
  return Math.min(MAX_VOLUME, Math.max(0, num));
}

/**
 * Ключ сайта по адресу.
 *
 * @param {string|null|undefined} hostname - Адрес сайта.
 *
 * @returns {string|null} `null`, если адреса нет.
 */
export function siteKey(hostname) {
  if (!hostname) return null;
  return hostname.replace(/^www\./i, "").toLowerCase();
}
