/** Popup. Коэффициент (1 = 100%), проценты только в подписи. */
import { DEFAULT_VOLUME, MAX_VOLUME, clampVolume, siteKey } from "../utils/settings.js";

const slider = document.getElementById("volumeSlider");
const volumeValue = document.getElementById("volumeValue");
const siteLabel = document.getElementById("siteLabel");
const resetBtn = document.getElementById("resetBtn");
const boostBtn = document.getElementById("boostBtn");
const autoLevelToggle = document.getElementById("autoLevelToggle");
const hint = document.getElementById("hint");

slider.min = "0";
slider.max = String(MAX_VOLUME);
slider.step = "0.05";

/** Ключ сайта текущей вкладки. */
let currentHost = null;

/** Текущая вкладка. */
let currentTabId = null;

init().catch((error) => {
  showError(error?.message || "Не удалось открыть вкладку");
});

/** Готовит регулятор для текущей вкладки. */
async function init() {
  const tab = await getActiveTab();
  if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) {
    showError("Открой обычную http/https-страницу с видео или аудио.");
    disableControls();
    return;
  }

  currentTabId = tab.id;
  currentHost = siteKey(new URL(tab.url).hostname);
  siteLabel.textContent = currentHost;

  await ensureContentScript(tab.id);

  const saved = await getSavedSettings(currentHost);
  const volume = saved.volume === undefined ? DEFAULT_VOLUME : saved.volume;
  setSlider(volume);
  autoLevelToggle.checked = Boolean(saved.autoLevel);
  await applySettingsToTab(volume, saved.autoLevel);
}

/**
 * Активная вкладка этого окна.
 *
 * @returns {Promise<chrome.tabs.Tab|null>} `null`, если вкладки нет.
 */
function getActiveTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(tabs?.[0] || null);
    });
  });
}

/**
 * Вставляет content-script, если его ещё нет.
 *
 * @param {number} tabId - Вкладка, куда стучимся.
 *
 * @returns {Promise<void>} Разрешается и когда вставить нельзя.
 */
function ensureContentScript(tabId) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: "getTabSettings" }, async () => {
      if (!chrome.runtime.lastError) {
        resolve();
        return;
      }
      try {
        await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          files: ["content/content.js"],
        });
      } catch {
        // chrome:// и магазин расширений скрипт не принимают.
      }
      resolve();
    });
  });
}

/**
 * Читает сохранённые настройки сайта.
 *
 * @param {string} host - Ключ сайта.
 *
 * @returns {Promise<{volume: number|undefined, autoLevel: boolean}>} `undefined` — записи нет, 0 — тишина.
 */
function getSavedSettings(host) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { type: "getSettingsForHost", host },
      (response) => {
        if (chrome.runtime.lastError || !response) {
          resolve({ volume: undefined, autoLevel: false });
          return;
        }
        const volume = response.volume;
        resolve({
          volume:
            typeof volume === "number" && Number.isFinite(volume)
              ? volume
              : undefined,
          autoLevel: Boolean(response.autoLevel),
        });
      }
    );
  });
}

/**
 * Сохраняет настройки сайта.
 *
 * @param {string} host - Ключ сайта.
 * @param {{volume: number, autoLevel: boolean}} settings - Коэффициент и положение автоуровня.
 */
function saveSettings(host, { volume, autoLevel }) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      {
        type: "setSettingsForHost",
        host,
        volume,
        autoLevel,
      },
      () => resolve()
    );
  });
}

/**
 * Применяет громкость и автоуровень на вкладке.
 *
 * @param {number} volume - Коэффициент громкости.
 * @param {boolean} autoLevel - Включён ли автоуровень.
 */
function applySettingsToTab(volume, autoLevel) {
  return new Promise((resolve) => {
    if (!currentTabId) {
      resolve();
      return;
    }
    chrome.tabs.sendMessage(
      currentTabId,
      {
        type: "setTabSettings",
        volume,
        autoLevel: Boolean(autoLevel),
      },
      () => {
        resolve();
      }
    );
  });
}

/**
 * Показывает коэффициент на ползунке.
 *
 * @param {number} volume - Коэффициент, который показать на ползунке.
 */
function setSlider(volume) {
  const value = clampVolume(volume);
  slider.value = String(value);
  volumeValue.textContent = `${Math.round(value * 100)}%`;
}

/**
 * Сохраняет громкость и применяет её на вкладке.
 *
 * @param {number|string} volume - Новый коэффициент с ползунка или кнопки.
 */
async function onVolumeChange(volume) {
  const value = clampVolume(volume);
  setSlider(value);
  if (!currentHost) return;
  const autoLevel = autoLevelToggle.checked;
  await saveSettings(currentHost, { volume: value, autoLevel });
  await applySettingsToTab(value, autoLevel);
}

/**
 * Сохраняет автоуровень и применяет его на вкладке.
 *
 * @param {boolean} enabled - Включён ли автоуровень.
 */
async function onAutoLevelChange(enabled) {
  if (!currentHost) return;
  const volume = clampVolume(slider.value);
  await saveSettings(currentHost, { volume, autoLevel: enabled });
  await applySettingsToTab(volume, enabled);
}

slider.addEventListener("input", (event) => {
  onVolumeChange(event.target.value);
});

autoLevelToggle.addEventListener("change", (event) => {
  onAutoLevelChange(Boolean(event.target.checked));
});

resetBtn.addEventListener("click", () => {
  onVolumeChange(DEFAULT_VOLUME);
});

/** Коэффициент 2 — это 200% на подписи. */
boostBtn.addEventListener("click", () => {
  onVolumeChange(2);
});

/** Отключает регулятор. */
function disableControls() {
  slider.disabled = true;
  resetBtn.disabled = true;
  boostBtn.disabled = true;
  autoLevelToggle.disabled = true;
}

/**
 * Пишет, почему регулятор недоступен.
 *
 * @param {string} message - Текст, который человек увидит в подсказке.
 */
function showError(message) {
  hint.textContent = message;
  hint.classList.add("warn");
  siteLabel.textContent = "недоступно";
}
