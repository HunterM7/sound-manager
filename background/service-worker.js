/** Фон: карта `siteSettings` в `chrome.storage.local`. Стандарт (1 и автоуровень выкл) не хранится. */
import { DEFAULT_VOLUME, clampVolume, siteKey } from "../utils/settings.js";

/** Ключ карты сайтов в `chrome.storage.local`. */
const SETTINGS_KEY = "siteSettings";

/**
 * Адрес сайта из ссылки вкладки.
 *
 * @param {string|undefined} url - Адрес вкладки.
 *
 * @returns {string|null} `null`, если адрес не разбирается.
 */
function safeHost(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * Стандартные громкость и автоуровень.
 *
 * @returns {SiteSettings} Громкость 1, автоуровень выключен.
 */
function emptySettings() {
  return {
    volume: DEFAULT_VOLUME,
    autoLevel: false,
  };
}

/**
 * Приводит запись сайта к громкости и автоуровню.
 *
 * @param {{volume?: number, autoLevel?: boolean}|null|undefined} raw - Запись сайта. Поля могут отсутствовать.
 */
function normalizeSiteSettings(raw) {
  return {
    volume: clampVolume(raw?.volume),
    autoLevel: Boolean(raw?.autoLevel),
  };
}

/**
 * Проверяет, что настройки стандартные.
 *
 * @param {SiteSettings} settings - Громкость и автоуровень сайта.
 *
 * @returns {boolean} `true` — громкость стандартная и автоуровень выключен.
 */
function isDefaultSettings(settings) {
  return settings.volume === DEFAULT_VOLUME && !settings.autoLevel;
}

/**
 * Настройки сайта из карты.
 *
 * @param {SiteSettingsMap} map - Сохранённые сайты.
 * @param {string|null|undefined} hostname - Адрес сайта.
 *
 * @returns {SiteSettings|null} `null`, если своей записи нет.
 */
function readSiteSettings(map, hostname) {
  const key = siteKey(hostname);
  if (!key) return null;
  const raw = map[key];
  if (!raw || typeof raw !== "object") return null;
  return normalizeSiteSettings(raw);
}

/**
 * Возвращает копию карты с обновлённым сайтом.
 *
 * @param {SiteSettingsMap} map - Сохранённые сайты.
 * @param {string|null|undefined} hostname - Адрес сайта.
 * @param {{volume?: number, autoLevel?: boolean}} patch - Только пришедшие поля: коэффициент и автоуровень.
 *
 * @returns {SiteSettingsMap} Стандартная пара убирает сайт из карты.
 */
function writeSiteSettings(map, hostname, patch) {
  const key = siteKey(hostname);
  if (!key) return map;

  const next = { ...map };
  const current = normalizeSiteSettings(next[key] || emptySettings());
  const merged = normalizeSiteSettings({ ...current, ...patch });

  if (isDefaultSettings(merged)) {
    delete next[key];
  } else {
    next[key] = {
      volume: merged.volume,
      autoLevel: merged.autoLevel,
    };
  }
  return next;
}

/**
 * Читает карту сайтов из хранилища.
 *
 * @param {function(SiteSettingsMap): void} callback - Куда отдать карту. В аргументе сохранённые сайты; пустая, если записей нет.
 */
function loadSettingsMap(callback) {
  chrome.storage.local.get(SETTINGS_KEY, (data) => {
    const map =
      data[SETTINGS_KEY] && typeof data[SETTINGS_KEY] === "object"
        ? data[SETTINGS_KEY]
        : {};
    callback(map);
  });
}

/**
 * Отдаёт сохранённые настройки загрузившейся вкладке.
 *
 * @param {number} tabId - Вкладка, которая догрузилась.
 * @param {chrome.tabs.TabChangeInfo} changeInfo - Что изменилось у вкладки.
 * @param {chrome.tabs.Tab} tab - Вкладка с адресом.
 */
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  if (!tab?.url || !/^https?:/i.test(tab.url)) return;

  const host = safeHost(tab.url);
  if (!host) return;

  loadSettingsMap((map) => {
    const settings = readSiteSettings(map, host);
    if (!settings) return;

    chrome.tabs.sendMessage(
      tabId,
      {
        type: "setTabSettings",
        volume: settings.volume,
        autoLevel: settings.autoLevel,
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });
});

/**
 * Читает и записывает настройки сайта.
 *
 * @param {{type?: string, host?: string, volume?: number, autoLevel?: boolean}|undefined} message - Запрос popup или content-script.
 * @param {chrome.runtime.MessageSender} _sender - Кто прислал. Для этих запросов не используется.
 * @param {function(*): void} sendResponse - Куда отдать ответ, когда хранилище ответит.
 *
 * @returns {boolean|undefined} `true` — ответ придёт после хранилища.
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "getSettingsForHost") {
    const host = message.host;
    loadSettingsMap((map) => {
      const custom = readSiteSettings(map, host);
      sendResponse(
        custom
          ? {
              volume: custom.volume,
              autoLevel: custom.autoLevel,
              hasCustom: true,
            }
          : { hasCustom: false }
      );
    });
    return true;
  }

  if (message?.type === "setSettingsForHost") {
    const host = message.host;
    const patch = {};
    if (message.volume != null) patch.volume = clampVolume(message.volume);
    if (typeof message.autoLevel === "boolean") {
      patch.autoLevel = message.autoLevel;
    }

    loadSettingsMap((map) => {
      const next = writeSiteSettings(map, host, patch);
      chrome.storage.local.set({ [SETTINGS_KEY]: next }, () => {
        sendResponse({ ok: true });
      });
    });
    return true;
  }
});
