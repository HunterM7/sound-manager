/** Обработка звука в мире страницы. */
(() => {
  /** Целевая средняя громкость автоуровня. */
  const TARGET_RMS = 0.12;

  /** Нижний предел усиления автоуровня. */
  const MIN_AGC = 0.35;

  /** Верхний предел усиления автоуровня. */
  const MAX_AGC = 3.5;

  /** Порог тишины автоуровня, доля полной громкости. */
  const SILENCE_RMS = 0.004;

  /**
   * Читает громкость и автоуровень, оставленные для страницы.
   *
   * @returns {{pendingVolume: number|null, pendingAutoLevel: boolean|null}} `null` — значения не было.
   */
  function readPendingFromDom() {
    const root = document.documentElement;
    const volumeRaw = root?.getAttribute("data-sound-manager-volume");
    const autoRaw = root?.getAttribute("data-sound-manager-autolevel");
    const pendingVolume = Number(volumeRaw);
    return {
      pendingVolume: Number.isFinite(pendingVolume) ? pendingVolume : null,
      pendingAutoLevel:
        autoRaw === "1" ? true : autoRaw === "0" ? false : null,
    };
  }

  /**
   * Подхватывает уже собранный граф.
   *
   * @returns {boolean} `false` — графа ещё нет.
   */
  function bootExisting() {
    const api = window.__soundManagerPageAudio;
    if (!api) return false;

    const { pendingVolume, pendingAutoLevel } = readPendingFromDom();
    if (pendingVolume != null) {
      api.setVolume(pendingVolume);
    }
    if (typeof pendingAutoLevel === "boolean") {
      api.setAutoLevel(pendingAutoLevel);
    }
    window.postMessage(
      {
        source: "sound-manager-page",
        type: "ready",
      },
      "*"
    );
    return true;
  }

  if (window.__soundManagerPageAudio) {
    bootExisting();
    return;
  }

  /** Уже подключённые ролики. */
  const hooked = new WeakSet();

  /** @type {AudioContext|null} */
  let audioContext = null;

  /** Общий вход всех роликов. */
  let inputGain = null;

  /** Усиление автоуровня. */
  let agcGain = null;

  let userGain = null;

  /** Замер громкости. */
  let analyser = null;

  /** Ограничитель пиков. */
  let limiter = null;

  let currentUserGain = 1;

  /** Включён ли автоуровень. */
  let autoLevelEnabled = false;

  let observer = null;

  let agcRunning = false;

  /** Текущее усиление автоуровня. */
  let agcValue = 1;

  /** Собирает цепь обработки звука. */
  function ensureGraph() {
    if (
      audioContext &&
      inputGain &&
      agcGain &&
      userGain &&
      analyser &&
      limiter
    ) {
      return;
    }

    audioContext = new (window.AudioContext || window.webkitAudioContext)();

    inputGain = audioContext.createGain();
    inputGain.gain.value = 1;

    analyser = audioContext.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.7;

    agcGain = audioContext.createGain();
    agcGain.gain.value = autoLevelEnabled ? agcValue : 1;

    userGain = audioContext.createGain();
    userGain.gain.value = currentUserGain;

    limiter = audioContext.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0.5;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;

    inputGain.connect(analyser);
    inputGain.connect(agcGain);
    agcGain.connect(userGain);
    userGain.connect(limiter);
    limiter.connect(audioContext.destination);
  }

  /**
   * Ставит громкость ползунка.
   *
   * @param {number} linear - Коэффициент. Отрицательный становится 0.
   */
  function setUserGain(linear) {
    currentUserGain = Math.max(0, linear);
    if (!userGain || !audioContext) return;
    userGain.gain.setTargetAtTime(
      currentUserGain,
      audioContext.currentTime,
      0.015
    );
  }

  /**
   * Ставит усиление автоуровня.
   *
   * @param {number} linear - Новый коэффициент автоуровня.
   * @param {number} timeConstant - Секунды сглаживания. Меньше — быстрее.
   */
  function setAgcLinear(linear, timeConstant) {
    agcValue = linear;
    if (!agcGain || !audioContext) return;
    agcGain.gain.setTargetAtTime(
      linear,
      audioContext.currentTime,
      timeConstant
    );
  }

  let gestureArmInstalled = false;

  /**
   * Был ли уже жест пользователя.
   *
   * @returns {boolean} `true` — жест уже был.
   */
  function hasUserActivation() {
    try {
      return Boolean(navigator.userActivation?.hasBeenActive);
    } catch {
      return false;
    }
  }

  /** Возобновляет звук после жеста пользователя. */
  function resumeContext() {
    if (!audioContext || audioContext.state !== "suspended") return;
    if (!hasUserActivation()) {
      armResumeOnGesture();
      return;
    }
    audioContext.resume().catch(() => {});
  }

  /** Ждёт жест, чтобы возобновить звук. */
  function armResumeOnGesture() {
    if (gestureArmInstalled) return;
    gestureArmInstalled = true;

    /**
     * Возобновляет звук по жесту.
     *
     * @param {Event} _event - Клик, клавиша или касание.
     */
    const onGesture = () => {
      if (!audioContext) return;
      if (audioContext.state === "suspended") {
        audioContext.resume().catch(() => {});
      }
      if (!audioContext || audioContext.state !== "suspended") {
        window.removeEventListener("pointerdown", onGesture, true);
        window.removeEventListener("keydown", onGesture, true);
        window.removeEventListener("touchstart", onGesture, true);
        gestureArmInstalled = false;
      }
    };

    window.addEventListener("pointerdown", onGesture, true);
    window.addEventListener("keydown", onGesture, true);
    window.addEventListener("touchstart", onGesture, true);
  }

  /**
   * Текущая громкость ролика.
   *
   * @returns {number} От 0 до 1. 0, если замера нет.
   */
  function measureRms() {
    if (!analyser) return 0;
    const buffer = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(buffer);
    let sum = 0;
    for (let i = 0; i < buffer.length; i += 1) {
      sum += buffer[i] * buffer[i];
    }
    return Math.sqrt(sum / buffer.length);
  }

  /** Подстраивает усиление под громкость ролика. */
  function agcTick() {
    if (!autoLevelEnabled) {
      agcRunning = false;
      setAgcLinear(1, 0.03);
      return;
    }

    agcRunning = true;
    const rms = measureRms();

    if (rms < SILENCE_RMS) {
      requestAnimationFrame(agcTick);
      return;
    }

    const desired = Math.min(MAX_AGC, Math.max(MIN_AGC, TARGET_RMS / rms));
    const timeConstant = desired < agcValue ? 0.08 : 0.45;
    setAgcLinear(desired, timeConstant);
    requestAnimationFrame(agcTick);
  }

  /** Запускает подстройку громкости. */
  function startAgc() {
    if (agcRunning || !autoLevelEnabled) return;
    ensureGraph();
    requestAnimationFrame(agcTick);
  }

  /**
   * Включает или выключает автоуровень. Ползунок не меняет.
   *
   * @param {boolean} enabled - Включить автоуровень.
   */
  function setAutoLevel(enabled) {
    autoLevelEnabled = Boolean(enabled);
    ensureGraph();
    scan();
    startObserver();
    resumeContext();

    if (autoLevelEnabled) {
      startAgc();
    } else {
      agcRunning = false;
      setAgcLinear(1, 0.03);
    }
  }

  /**
   * Подключает ролик к графу. Уже подключённый не трогает.
   *
   * @param {Element|null|undefined} media - Узел из документа. Берём только `<audio>` и `<video>`.
   */
  function hookMedia(media) {
    if (!media || hooked.has(media)) return;
    if (media.tagName !== "AUDIO" && media.tagName !== "VIDEO") return;

    try {
      ensureGraph();
      const source = audioContext.createMediaElementSource(media);
      source.connect(inputGain);
      hooked.add(media);

      media.addEventListener("play", resumeContext, { passive: true });
      if (!media.paused) resumeContext();
      if (autoLevelEnabled) startAgc();
    } catch {
      hooked.add(media);
    }
  }

  /** Подключает ролики, которые уже есть на странице. */
  function scan() {
    document.querySelectorAll("audio, video").forEach(hookMedia);
  }

  /** Следит за появлением новых роликов. */
  function startObserver() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches?.("audio, video")) hookMedia(node);
          node.querySelectorAll?.("audio, video").forEach(hookMedia);
        }
      }
    });
    observer.observe(document.documentElement || document, {
      childList: true,
      subtree: true,
    });
  }

  /** Доступ к громкости этой страницы. */
  window.__soundManagerPageAudio = {
    /**
     * Ставит громкость ползунка.
     *
     * @param {number} volume - Коэффициент. Нечисло игнорируется.
     */
    setVolume(volume) {
      const value = Number(volume);
      if (!Number.isFinite(value)) return;
      ensureGraph();
      setUserGain(Math.max(0, value));
      scan();
      startObserver();
      resumeContext();
      if (autoLevelEnabled) startAgc();
    },
    setAutoLevel,
  };

  /**
   * Принимает настройки от расширения.
   *
   * @param {MessageEvent} event - Сообщение расширения.
   */
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "sound-manager-extension") return;

    if (data.type === "setSettings") {
      if (typeof data.autoLevel === "boolean") {
        window.__soundManagerPageAudio.setAutoLevel(data.autoLevel);
      }
      if (data.volume != null) {
        window.__soundManagerPageAudio.setVolume(data.volume);
      }
      window.postMessage(
        {
          source: "sound-manager-page",
          type: "settingsApplied",
        },
        "*"
      );
    }
  });

  const pendingState = readPendingFromDom();
  if (typeof pendingState.pendingAutoLevel === "boolean") {
    autoLevelEnabled = pendingState.pendingAutoLevel;
  }

  if (pendingState.pendingVolume != null) {
    window.__soundManagerPageAudio.setVolume(pendingState.pendingVolume);
  } else {
    scan();
    startObserver();
  }

  if (autoLevelEnabled) {
    window.__soundManagerPageAudio.setAutoLevel(true);
  }

  window.postMessage(
    {
      source: "sound-manager-page",
      type: "ready",
    },
    "*"
  );
})();
