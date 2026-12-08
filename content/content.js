/** Мост между расширением и звуком страницы. */
(async () => {
  const { DEFAULT_VOLUME, clampVolume } = await import(
    chrome.runtime.getURL("utils/settings.js")
  );

  let injected = false;
  let pageReady = false;
  let appliedVolume = DEFAULT_VOLUME;
  let appliedAutoLevel = false;

  /** Громкость для страницы. */
  let pendingVolume = null;

  /** Автоуровень для страницы. */
  let pendingAutoLevel = null;

  let handshakeDone = false;

  /**
   * Адрес этой страницы.
   *
   * @returns {string|null} `null`, если у документа нет адреса.
   */
  function hostName() {
    try {
      return location.hostname;
    } catch {
      return null;
    }
  }

  /**
   * Отправляет команду странице.
   *
   * @param {{type: string, volume: number, autoLevel: boolean}} payload - Команда странице.
   */
  function postToPage(payload) {
    window.postMessage(
      {
        source: "sound-manager-extension",
        ...payload,
      },
      "*"
    );
  }

  /**
   * Передаёт странице громкость и автоуровень.
   *
   * @param {number} volume - Коэффициент громкости.
   * @param {boolean} autoLevel - Включён ли автоуровень.
   */
  function setPagePending(volume, autoLevel) {
    const root = document.documentElement;
    if (!root) return;
    root.setAttribute("data-sound-manager-volume", String(clampVolume(volume)));
    root.setAttribute("data-sound-manager-autolevel", autoLevel ? "1" : "0");
  }

  /** Подключает обработку звука на странице. */
  function injectPageScript() {
    const volume = pendingVolume ?? appliedVolume;
    const autoLevel = pendingAutoLevel ?? appliedAutoLevel;
    setPagePending(volume, autoLevel);

    if (injected) {
      if (pageReady) {
        postToPage({
          type: "setSettings",
          volume,
          autoLevel,
        });
      }
      return;
    }

    injected = true;
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("content/page-audio.js");
    script.async = false;

    const root = document.documentElement || document.head || document.body;
    if (!root) {
      injected = false;
      return;
    }

    script.addEventListener("load", () => {
      pageReady = true;
      postToPage({
        type: "setSettings",
        volume: pendingVolume ?? appliedVolume,
        autoLevel: pendingAutoLevel ?? appliedAutoLevel,
      });
      script.remove();
    });

    script.addEventListener("error", () => {
      injected = false;
      pageReady = false;
    });

    root.appendChild(script);
  }

  /**
   * Применяет громкость и автоуровень на странице.
   *
   * @param {{volume?: number|null, autoLevel?: boolean}} settings - Новые громкость и автоуровень. Пропущенное поле не меняет.
   */
  function applySettings({ volume, autoLevel }) {
    if (volume != null) {
      appliedVolume = clampVolume(volume);
      pendingVolume = appliedVolume;
    }
    if (typeof autoLevel === "boolean") {
      appliedAutoLevel = autoLevel;
      pendingAutoLevel = autoLevel;
    }
    injectPageScript();
  }

  /**
   * Читает сохранённые настройки страницы.
   *
   * @param {string} host - Адрес этой страницы.
   *
   * @returns {Promise<{volume: number, autoLevel: boolean, hasCustom: boolean}>} `hasCustom: false` — записи нет.
   */
  function readSavedSettings(host) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { type: "getSettingsForHost", host },
        (response) => {
          if (chrome.runtime.lastError || !response) {
            resolve({
              volume: DEFAULT_VOLUME,
              autoLevel: false,
              hasCustom: false,
            });
            return;
          }
          resolve({
            volume: clampVolume(response.volume),
            autoLevel: Boolean(response.autoLevel),
            hasCustom: Boolean(response.hasCustom),
          });
        }
      );
    });
  }

  /** Применяет сохранённые настройки. Без своей записи плеер не трогает. */
  async function loadAndApply() {
    const host = hostName();
    if (!host) return;

    const saved = await readSavedSettings(host);
    if (!saved.hasCustom) {
      const pageWasAdjusted =
        injected || appliedVolume !== DEFAULT_VOLUME || appliedAutoLevel;
      appliedVolume = DEFAULT_VOLUME;
      appliedAutoLevel = false;
      if (!pageWasAdjusted) {
        pendingVolume = null;
        pendingAutoLevel = null;
        return;
      }
      applySettings({
        volume: DEFAULT_VOLUME,
        autoLevel: false,
      });
      return;
    }

    applySettings({
      volume: saved.volume,
      autoLevel: saved.autoLevel,
    });
  }

  /**
   * Принимает ответ страницы.
   *
   * @param {MessageEvent} event - Сообщение от страницы.
   */
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "sound-manager-page") return;

    if (data.type === "ready") {
      pageReady = true;
      if (!handshakeDone) {
        handshakeDone = true;
        postToPage({
          type: "setSettings",
          volume: pendingVolume ?? appliedVolume,
          autoLevel: pendingAutoLevel ?? appliedAutoLevel,
        });
      }
      return;
    }

    if (data.type === "settingsApplied") {
      pageReady = true;
    }
  });

  /**
   * Принимает настройки громкости для страницы.
   *
   * @param {{type?: string, volume?: number, autoLevel?: boolean}|undefined} message - Команда popup или фона.
   * @param {chrome.runtime.MessageSender} _sender - Кто прислал. Здесь не используется.
   * @param {function(*): void} sendResponse - Куда сразу отдать `{ ok: true }`.
   *
   * @returns {boolean} `false` — ответ уже отдан.
   */
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "setTabSettings") {
      applySettings({
        volume: message.volume,
        autoLevel: Boolean(message.autoLevel),
      });
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "getTabSettings") {
      sendResponse({ ok: true });
      return false;
    }
  });

  /**
   * Применяет настройки, когда их изменили.
   *
   * @param {Object.<string, chrome.storage.StorageChange>} changes - Изменённые ключи хранилища.
   * @param {string} area - Область хранилища.
   */
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.siteSettings) return;
    loadAndApply();
  });

  loadAndApply();
  document.addEventListener("DOMContentLoaded", loadAndApply, { once: true });
  window.addEventListener("load", loadAndApply, { once: true });

  /**
   * Подключает звук, когда ролик начинает играть.
   *
   * @param {Event} event - Событие воспроизведения.
   */
  document.addEventListener(
    "play",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLMediaElement)) return;
      if (
        pendingVolume == null &&
        !appliedAutoLevel &&
        appliedVolume === DEFAULT_VOLUME
      ) {
        return;
      }
      applySettings({
        volume: appliedVolume,
        autoLevel: appliedAutoLevel,
      });
    },
    true
  );

  /** Прошлый адрес страницы. */
  let lastHref = location.href;

  /** Следит за сменой адреса без перезагрузки. */
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      loadAndApply();
    }
  }, 1200);
})();
