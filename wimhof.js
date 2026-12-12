(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  // ---------- Конфигурация ----------
  const MODES = {
    beginner: { label: 'Начинающий', start: 30, step: 30, cap: 90, peak: 120 },
    normal:   { label: 'Обычный',    start: 60, step: 30, cap: 150 },
    advanced: { label: 'Продвинутый', start: 90, step: 30, cap: 150 },
  };

  const CFG = {
    breaths: 30,
    inhaleMs: 2000,
    exhaleMs: 2000,
    recoveryMs: 15000,
    recoveryExhaleMs: 2000,
    breakMs: 5000,
    leadInMs: 3000,
  };

  const state = {
    running: false,
    mode: 'beginner',
    rounds: 3,
    round: 0,
    breath: 0,
    phase: 'idle',
    phaseStart: 0,
    duration: 0,
    paused: false,
    pauseAt: 0,
    sound: true,
    voice: true,
    beats: true,
    beatsVolume: 0.35,
    audio: null,
    beatsNodes: null,
    records: [],
    startedAt: 0,
    raf: 0,
  };

  const pick = { mode: null, rounds: null };

  const ui = {
    setup: $('setup'),
    session: $('session'),
    summary: $('summary'),
    modeGrid: $('modeGrid'),
    roundsRow: $('roundsRow'),
    startBtn: $('startBtn'),
    startSummary: $('startSummary'),
    retentionPlan: $('retentionPlan'),
    roundDots: $('roundDots'),
    roundLabel: $('roundLabel'),
    circleWrap: $('circleWrap'),
    phaseLabel: $('phaseLabel'),
    phaseValue: $('phaseValue'),
    phaseSub: $('phaseSub'),
    hint: $('sessionHint'),
    progressBar: $('progressBar'),
    pauseBtn: $('pauseBtn'),
    skipBtn: $('skipBtn'),
    exitBtn: $('exitBtn'),
    soundToggle: $('soundToggle'),
    soundLabel: $('soundLabel'),
    sessionSound: $('sessionSound'),
    voiceToggle: $('voiceToggle'),
    beatsToggle: $('beatsToggle'),
    beatsVolume: $('beatsVolume'),
    againBtn: $('againBtn'),
    settingsBtn: $('settingsBtn'),
    statRounds: $('statRounds'),
    statBest: $('statBest'),
    statTime: $('statTime'),
    retentionList: $('retentionList'),
    summaryTitle: $('summaryTitle'),
    summaryText: $('summaryText'),
  };

  const RING_C = 2 * Math.PI * 150;
  ui.progressBar.style.strokeDasharray = String(RING_C);
  ui.progressBar.style.strokeDashoffset = String(RING_C);

  let lastValue = '';
  let voices = [];

  // ---------- Утилиты ----------
  function fmt(sec) {
    const s = Math.max(0, Math.floor(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function schedule(mode, rounds) {
    return Array.from({ length: rounds }, (_, i) => retentionAt(mode, i, rounds));
  }

  function retentionAt(mode, roundIndex, totalRounds) {
    const m = MODES[mode];

    // Начинающие: задержка растёт 0:30 → 1:00 → 1:30.
    // В практике из 5 раундов последний раунд — 2:00.
    // В практике из 10 раундов 2:00 начинается с 8-го раунда.
    if (mode === 'beginner') {
      if (totalRounds === 5 && roundIndex === 4) return m.peak;
      if (totalRounds === 10 && roundIndex >= 7) return m.peak;
    }

    return Math.min(m.start + m.step * roundIndex, m.cap);
  }

  function pluralRounds(n) {
    return n === 3 ? 'раунда' : 'раундов';
  }

  // ---------- Звук ----------
  function ensureAudio() {
    try {
      if (!state.audio) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        state.audio = new Ctx();
      }
      if (state.audio.state === 'suspended') state.audio.resume().catch(() => {});
      return state.audio;
    } catch (e) {
      return null;
    }
  }

  function tone(freq, dur, vol = 0.04) {
    if (!state.sound) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(vol, ctx.currentTime + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + dur + 0.05);
    } catch (e) { /* звук не критичен */ }
  }

  function chord() {
    tone(392, 1.8, 0.03);
    tone(523.25, 1.8, 0.026);
    tone(659.25, 1.8, 0.022);
  }

  // Бинауральные биты: тёплый низкий тембр.
  // 180 Гц слева / 186 Гц справа → разница 6 Гц (тета-ритм, расслабление).
  // Низкочастотный фильтр убирает резкость, подложка 90 Гц даёт мягкость.
  // Слышны только в наушниках — по одному каналу в каждое ухо.
  function beatsMasterTarget() {
    return Math.max(0.0001, 0.25 * state.beatsVolume);
  }

  function startBeats() {
    if (!state.sound || !state.beats) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    if (state.beatsNodes) return;

    const now = ctx.currentTime;

    // fade — только плавное появление/затухание, 0 → 1
    const fade = ctx.createGain();
    fade.gain.value = 0.0001;
    fade.gain.linearRampToValueAtTime(1, now + 5);
    fade.connect(ctx.destination);

    // vol — громкость, задаётся напрямую (без чтения value)
    const vol = ctx.createGain();
    vol.gain.value = beatsMasterTarget();
    vol.connect(fade);

    // медленное «дыхание» громкости — как мягкая волна
    const mod = ctx.createGain();
    mod.gain.value = 1;
    mod.connect(vol);

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 620;
    lowpass.Q.value = 0.3;
    lowpass.connect(mod);

    const oscs = [];

    const makeChannel = (freq, pan) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const gain = ctx.createGain();
      gain.gain.value = 0.42;
      let tail = gain;
      if (ctx.createStereoPanner) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = pan;
        gain.connect(panner);
        tail = panner;
      }
      tail.connect(lowpass);
      osc.connect(gain);
      osc.start();
      oscs.push(osc);
      return { osc, gain };
    };

    const left = makeChannel(180, -1);
    const right = makeChannel(186, 1);

    // тёплая подложка без бита
    const padGain = ctx.createGain();
    padGain.gain.value = 0.22;
    padGain.connect(lowpass);
    [90, 90.6].forEach((f) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      osc.connect(padGain);
      osc.start();
      oscs.push(osc);
    });

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.25;
    lfo.connect(lfoGain).connect(mod.gain);
    lfo.start();
    oscs.push(lfo);

    state.beatsNodes = { fade, vol, mod, left, right, oscs };
  }

  function stopBeats(fade = 0.6) {
    const nodes = state.beatsNodes;
    state.beatsNodes = null;
    if (!nodes || !state.audio) return;
    const ctx = state.audio;
    try {
      const now = ctx.currentTime;
      const gain = nodes.fade.gain;
      // cancelAndHold сохраняет текущую громкость — без скачков и клиппинга
      if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(now);
      else gain.cancelScheduledValues(now);
      gain.setTargetAtTime(0.0001, now, fade / 3);
      const stopAt = now + fade + 0.4;
      nodes.oscs.forEach((osc) => {
        try { osc.stop(stopAt); } catch (e) { /* уже остановлен */ }
      });
    } catch (e) { /* ignore */ }
  }

  function setBeatsVolume(value) {
    state.beatsVolume = Math.max(0, Math.min(1, value));
    if (state.beatsNodes && state.audio) {
      const now = state.audio.currentTime;
      try {
        state.beatsNodes.vol.gain.setTargetAtTime(beatsMasterTarget(), now, 0.08);
      } catch (e) { /* ignore */ }
    }
    if (ui.beatsVolume) ui.beatsVolume.value = String(Math.round(state.beatsVolume * 100));
    persist();
  }

  function loadVoices() {
    if (!('speechSynthesis' in window)) return;
    voices = window.speechSynthesis.getVoices();
  }
  if ('speechSynthesis' in window) {
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  function speak(text) {
    if (!state.sound || !state.voice || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ru-RU';
      u.rate = 0.95;
      u.pitch = 0.95;
      u.volume = 0.9;
      const v = voices.find((x) => x.lang && x.lang.toLowerCase().startsWith('ru'));
      if (v) u.voice = v;
      synth.speak(u);
    } catch (e) { /* без голоса */ }
  }

  function setSound(on) {
    state.sound = on;
    [ui.soundToggle, ui.sessionSound].forEach((b) => {
      if (!b) return;
      b.classList.toggle('muted', !on);
      b.setAttribute('aria-pressed', String(on));
    });
    if (ui.soundLabel) ui.soundLabel.textContent = on ? 'Звук включён' : 'Звук выключен';
    if (!on) {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      stopBeats(0.25);
    } else if (state.running && !state.paused) {
      startBeats();
    }
    persist();
  }

  function setVoice(on) {
    state.voice = on;
    if (ui.voiceToggle) {
      ui.voiceToggle.classList.toggle('off', !on);
      ui.voiceToggle.setAttribute('aria-pressed', String(on));
    }
    if (!on && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    persist();
  }

  function setBeats(on) {
    state.beats = on;
    if (ui.beatsToggle) {
      ui.beatsToggle.classList.toggle('off', !on);
      ui.beatsToggle.setAttribute('aria-pressed', String(on));
    }
    if (!on) stopBeats(0.35);
    else if (state.running && !state.paused && state.sound) startBeats();
    persist();
  }

  function cue(phase) {
    if (!state.sound) return;
    switch (phase) {
      case 'leadin':
        speak('Приготовься');
        break;
      case 'inhale':
        speak('Вдох');
        break;
      case 'exhale':
        speak('Выдох');
        break;
      case 'retention':
        speak('Выдохни полностью. Задерживай дыхание');
        tone(196, 1, 0.05);
        break;
      case 'rec-inhale':
        speak('Глубокий вдох. Держи пятнадцать секунд');
        tone(523.25, 0.45, 0.04);
        break;
      case 'rec-exhale':
        speak('Выдохни');
        break;
      case 'break':
        speak(`Раунд ${state.round + 1}`);
        tone(392, 0.3, 0.03);
        break;
      default:
        break;
    }
  }

  // ---------- Настройка ----------
  function updateStart() {
    if (!pick.mode || !pick.rounds) {
      ui.startBtn.disabled = true;
      ui.startSummary.textContent = 'Выберите уровень и количество раундов';
      ui.retentionPlan.classList.add('hidden');
      ui.retentionPlan.innerHTML = '';
      return;
    }
    const m = MODES[pick.mode];
    const s = schedule(pick.mode, pick.rounds);
    ui.startBtn.disabled = false;
    ui.startSummary.innerHTML =
      `<strong>${m.label}</strong> · ${pick.rounds} ${pluralRounds(pick.rounds)} · ` +
      `задержки ${fmt(s[0])} → ${fmt(s[s.length - 1])}`;
    ui.retentionPlan.classList.remove('hidden');
    const peak = Math.max(...s);
    ui.retentionPlan.innerHTML =
      '<span class="plan-label">План задержек</span>' +
      s.map((sec, i) =>
        `<span class="plan-chip${sec === peak ? ' max' : ''}"><span>Р${i + 1}</span><b>${fmt(sec)}</b></span>`
      ).join('');
  }

  function persist() {
    try {
      localStorage.setItem('prana.wimhof.v1', JSON.stringify({
        mode: pick.mode,
        rounds: pick.rounds,
        sound: state.sound,
        voice: state.voice,
        beats: state.beats,
        beatsVolume: state.beatsVolume,
      }));
    } catch (e) { /* ignore */ }
  }

  function selectMode(mode) {
    pick.mode = mode;
    ui.modeGrid.querySelectorAll('.mode-card').forEach((b) => {
      b.classList.toggle('selected', b.dataset.mode === mode);
    });
    updateStart();
    persist();
  }

  function selectRounds(n) {
    pick.rounds = n;
    ui.roundsRow.querySelectorAll('.round-btn').forEach((b) => {
      b.classList.toggle('selected', Number(b.dataset.rounds) === n);
    });
    updateStart();
    persist();
  }

  ui.modeGrid.addEventListener('click', (e) => {
    const card = e.target.closest('.mode-card');
    if (card) selectMode(card.dataset.mode);
  });

  ui.roundsRow.addEventListener('click', (e) => {
    const btn = e.target.closest('.round-btn');
    if (btn) selectRounds(Number(btn.dataset.rounds));
  });

  ui.soundToggle.addEventListener('click', () => setSound(!state.sound));
  ui.sessionSound.addEventListener('click', () => setSound(!state.sound));
  if (ui.voiceToggle) ui.voiceToggle.addEventListener('click', () => setVoice(!state.voice));
  if (ui.beatsToggle) ui.beatsToggle.addEventListener('click', () => setBeats(!state.beats));
  if (ui.beatsVolume) {
    ui.beatsVolume.value = String(Math.round(state.beatsVolume * 100));
    ui.beatsVolume.addEventListener('input', () => setBeatsVolume(Number(ui.beatsVolume.value) / 100));
  }

  // ---------- Фазы ----------
  function setPhase(phase, duration) {
    state.phase = phase;
    state.duration = duration;
    state.phaseStart = performance.now();
    state.paused = false;
    state.pauseAt = 0;
    renderPhase();
    cue(phase);
    updatePauseBtn();
  }

  function renderPhase() {
    const p = state.phase;
    let label = '';
    let value = '';
    let sub = '';
    let hint = '';
    let inhaled = false;
    let dur = CFG.exhaleMs;

    ui.skipBtn.classList.add('hidden');

    switch (p) {
      case 'leadin':
        label = 'Приготовься';
        value = '3';
        sub = 'сядь удобно, спина прямая';
        hint = 'Сделай спокойный вдох и настройся на практику';
        inhaled = false;
        dur = CFG.inhaleMs;
        break;
      case 'inhale':
        label = 'Вдох';
        value = String(state.breath + 1);
        sub = `цикл ${state.breath + 1} из ${CFG.breaths}`;
        hint = 'Полный вдох — сначала живот, затем грудь';
        inhaled = true;
        dur = CFG.inhaleMs;
        break;
      case 'exhale':
        label = 'Выдох';
        value = String(state.breath + 1);
        sub = `цикл ${state.breath + 1} из ${CFG.breaths}`;
        hint = 'Выдох без усилия, оставь немного воздуха';
        inhaled = false;
        dur = CFG.exhaleMs;
        break;
      case 'retention':
        label = 'Задержка';
        value = '0:00';
        sub = `максимум ${fmt(state.duration / 1000)}`;
        hint = 'Держи заданное время. Если нужно вдохнуть раньше — нажми «Дышать»';
        inhaled = false;
        ui.skipBtn.classList.remove('hidden');
        break;
      case 'rec-inhale':
        label = 'Глубокий вдох';
        value = '0:15';
        sub = 'держи 15 секунд';
        hint = 'Вдохни максимально глубоко и держи, пока идёт отсчёт';
        inhaled = true;
        dur = 2500;
        break;
      case 'rec-exhale':
        label = 'Выдохни';
        value = '';
        sub = state.round + 1 >= state.rounds ? 'и заверши практику' : 'и переходим к перерыву';
        hint = 'Расслабься и выдохни';
        inhaled = false;
        dur = CFG.recoveryExhaleMs;
        break;
      case 'break':
        label = 'Перерыв';
        value = '0:05';
        sub = 'перед следующим раундом';
        hint = '5 секунд отдыха — и продолжаем';
        inhaled = false;
        dur = CFG.exhaleMs;
        break;
      default:
        return;
    }

    ui.phaseLabel.textContent = label;
    ui.phaseValue.textContent = value;
    ui.phaseSub.textContent = sub;
    ui.hint.textContent = hint;
    lastValue = value;

    ui.circleWrap.classList.toggle('inhaled', inhaled);
    ui.circleWrap.style.setProperty('--breath-dur', `${dur}ms`);
    ui.progressBar.style.strokeDashoffset = String(RING_C);
  }

  function currentElapsed() {
    const now = state.paused ? state.pauseAt : performance.now();
    return Math.max(0, Math.min(now - state.phaseStart, state.duration));
  }

  function updateFrame(elapsed) {
    const p = state.phase;
    const dur = state.duration || 1;
    const pct = Math.min(elapsed / dur, 1);
    let fill = pct;
    if (p === 'exhale' || p === 'rec-inhale' || p === 'break') fill = 1 - pct;
    ui.progressBar.style.strokeDashoffset = String(RING_C * (1 - Math.max(0, Math.min(1, fill))));

    let v = null;
    if (p === 'leadin') {
      v = String(Math.max(1, Math.ceil((dur - elapsed) / 1000)));
    } else if (p === 'retention') {
      v = fmt(Math.min(elapsed, dur) / 1000);
    } else if (p === 'rec-inhale') {
      v = fmt(Math.ceil(Math.max(0, dur - elapsed) / 1000));
    } else if (p === 'break') {
      v = fmt(Math.ceil(Math.max(0, dur - elapsed) / 1000));
    }
    if (v !== null && v !== lastValue) {
      ui.phaseValue.textContent = v;
      lastValue = v;
    }
  }

  let lastFrame = 0;

  function loop(ts) {
    if (!state.running) return;

    // Если вкладка «спала», не проматываем практику вперёд — сдвигаем фазу.
    if (!state.paused && lastFrame && ts - lastFrame > 2500) {
      state.phaseStart += ts - lastFrame - 16;
    }
    lastFrame = ts;

    const elapsed = currentElapsed();
    updateFrame(elapsed);
    if (elapsed >= state.duration) advance(elapsed);
    if (state.running) state.raf = requestAnimationFrame(loop);
  }

  function advance(elapsed) {
    switch (state.phase) {
      case 'leadin':
        beginRound();
        break;
      case 'inhale':
        setPhase('exhale', CFG.exhaleMs);
        break;
      case 'exhale':
        if (state.breath >= CFG.breaths - 1) {
          startRetention();
        } else {
          state.breath += 1;
          setPhase('inhale', CFG.inhaleMs);
        }
        break;
      case 'retention':
        recordRetention(elapsed);
        startRecovery();
        break;
      case 'rec-inhale':
        setPhase('rec-exhale', CFG.recoveryExhaleMs);
        break;
      case 'rec-exhale':
        state.round += 1;
        if (state.round >= state.rounds) finish();
        else startBreak();
        break;
      case 'break':
        beginRound();
        break;
      default:
        break;
    }
  }

  function beginRound() {
    state.breath = 0;
    updateDots();
    updateRoundLabel();
    setPhase('inhale', CFG.inhaleMs);
  }

  function startRetention() {
    const target = retentionAt(state.mode, state.round, state.rounds);
    setPhase('retention', target * 1000);
  }

  function recordRetention(elapsed) {
    state.records.push({
      round: state.round + 1,
      seconds: Math.max(0, Math.round(elapsed / 1000)),
      target: Math.round(state.duration / 1000),
    });
  }

  function startRecovery() {
    setPhase('rec-inhale', CFG.recoveryMs);
  }

  function startBreak() {
    setPhase('break', CFG.breakMs);
  }

  // ---------- Сессия ----------
  function buildDots() {
    ui.roundDots.innerHTML = '';
    for (let i = 0; i < state.rounds; i += 1) {
      const d = document.createElement('span');
      d.className = 'dot';
      ui.roundDots.appendChild(d);
    }
  }

  function updateDots() {
    Array.from(ui.roundDots.children).forEach((d, i) => {
      d.classList.toggle('done', i < state.round);
      d.classList.toggle('active', i === state.round);
    });
  }

  function updateRoundLabel() {
    const mode = MODES[state.mode] ? MODES[state.mode].label : '';
    ui.roundLabel.textContent = `${mode} · Раунд ${Math.min(state.round + 1, state.rounds)} / ${state.rounds}`;
  }

  function updatePauseBtn() {
    ui.pauseBtn.textContent = state.paused ? 'Продолжить' : 'Пауза';
    ui.session.classList.toggle('paused', state.paused);
  }

  function startSession() {
    state.mode = pick.mode || state.mode;
    state.rounds = pick.rounds || state.rounds;
    state.round = 0;
    state.breath = 0;
    state.records = [];
    state.paused = false;
    state.running = true;
    state.startedAt = Date.now();
    lastFrame = 0;

    ui.setup.classList.add('hidden');
    ui.summary.classList.add('hidden');
    ui.session.classList.remove('hidden');
    document.body.classList.add('session-active');
    window.scrollTo(0, 0);

    buildDots();
    updateDots();
    updateRoundLabel();
    setPhase('leadin', CFG.leadInMs);
    startBeats();

    cancelAnimationFrame(state.raf);
    state.raf = requestAnimationFrame(loop);
  }

  function finish() {
    state.running = false;
    cancelAnimationFrame(state.raf);
    stopBeats(1.2);
    speak('Практика завершена. Отличная работа');
    chord();

    const totalSec = (Date.now() - state.startedAt) / 1000;
    const best = state.records.reduce((mx, r) => Math.max(mx, r.seconds), 0);

    ui.session.classList.add('hidden');
    ui.summary.classList.remove('hidden');
    document.body.classList.add('session-active');
    window.scrollTo(0, 0);

    ui.statRounds.textContent = String(state.rounds);
    ui.statBest.textContent = fmt(best);
    ui.statTime.textContent = fmt(totalSec);
    ui.summaryTitle.textContent = 'Отличная работа';
    ui.summaryText.textContent =
      `${MODES[state.mode].label} · ${state.rounds} ${pluralRounds(state.rounds)} дыхания Вима Хофа. ` +
      'Побудь ещё немного в тишине и наблюдай за состоянием.';

    ui.retentionList.innerHTML = state.records.map((r) =>
      `<span class="retention-chip">Раунд ${r.round} · <b>${fmt(r.seconds)}</b> / ${fmt(r.target)}</span>`
    ).join('');
  }

  function exitToSetup() {
    state.running = false;
    cancelAnimationFrame(state.raf);
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    stopBeats(0.3);
    state.phase = 'idle';
    state.paused = false;
    ui.session.classList.add('hidden');
    ui.summary.classList.add('hidden');
    ui.setup.classList.remove('hidden');
    document.body.classList.remove('session-active');
    updatePauseBtn();
    window.scrollTo(0, 0);
  }

  function togglePause() {
    if (!state.running) return;
    if (state.paused) {
      state.phaseStart += performance.now() - state.pauseAt;
      state.paused = false;
      state.pauseAt = 0;
      lastFrame = 0;
      startBeats();
    } else {
      state.paused = true;
      state.pauseAt = performance.now();
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      stopBeats(0.3);
    }
    updatePauseBtn();
  }

  // ---------- События ----------
  ui.startBtn.addEventListener('click', () => {
    if (!pick.mode || !pick.rounds) return;
    if (!state.audio) {
      // создаём аудио внутри жеста пользователя
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) state.audio = new Ctx();
      } catch (e) { /* ignore */ }
    }
    startSession();
  });

  ui.exitBtn.addEventListener('click', exitToSetup);
  ui.settingsBtn.addEventListener('click', exitToSetup);
  ui.againBtn.addEventListener('click', startSession);
  ui.pauseBtn.addEventListener('click', togglePause);

  ui.skipBtn.addEventListener('click', () => {
    if (state.phase !== 'retention') return;
    const elapsed = currentElapsed();
    state.paused = false;
    recordRetention(elapsed);
    startRecovery();
  });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
      if (!ui.session.classList.contains('hidden')) {
        e.preventDefault();
        togglePause();
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.running && !state.paused) togglePause();
  });

  // ---------- Восстановление настроек ----------
  try {
    const saved = JSON.parse(localStorage.getItem('prana.wimhof.v1') || 'null');
    if (saved) {
      if (saved.mode && MODES[saved.mode]) selectMode(saved.mode);
      if ([3, 5, 10].includes(saved.rounds)) selectRounds(saved.rounds);
      if (saved.voice === false) setVoice(false);
      if (saved.beats === false) setBeats(false);
      if (typeof saved.beatsVolume === 'number') setBeatsVolume(saved.beatsVolume);
      if (saved.sound === false) setSound(false);
    }
  } catch (e) { /* ignore */ }

  updateStart();

  // Небольшой отладочный доступ (не влияет на работу интерфейса)
  window.__prana = { state, CFG, advance };
})();
