// js/tournament.js — Modalità "Sfida / Torneo di Classe" (Gamified Classroom Challenge)
//
// Supporta 3 formati di sfida (Blitz 90s, Maratona 10 Formule, Esame di Stato Avanzato),
// filtro per livello scolastico (Biennio, Triennio, Tutto), timer countdown live,
// moltiplicatore combo streak (x1 → x2 → x3), feedback audiovisivo, suggerimento
// passo-passo in caso di errore/salto e Classifica Locale di Classe in localStorage
// con copia rapida ed esportazione CSV per il docente.

import { FORMULAS } from './formulas.js';
import { parseEquation } from './parser.js';
import { isGoalReached, suggestNextStep } from './algebra.js';
import { solveFormulaSteps } from './worksheet-export.js';
import { prettyVar } from './render.js';
import { toPretty } from './ast.js';
import { t } from './i18n.js';

// ---------------------------------------------------------------------------
// 1. Configurazione Modalità Torneo & Livelli Scolastici
// ---------------------------------------------------------------------------

export const TOURNAMENT_STORAGE_KEY = 'formuleInverse.classLeaderboard';
export const TOURNAMENT_PLAYER_KEY = 'formuleInverse.lastPlayerName';

export const TOURNAMENT_MODES = {
  blitz90: {
    id: 'blitz90',
    icon: '⚡',
    name: 'Blitz 90s',
    durationSeconds: 90,
    targetCount: null, // illimitato finché non scade il timer
    minDifficulty: 1,
    maxDifficulty: 4,
    scoreFactor: 1.0,
    description: '90 secondi al cardiopalma: ricava quante più formule inverse puoi!',
  },
  marathon10: {
    id: 'marathon10',
    icon: '🏃',
    name: 'Maratona 10 Formule',
    durationSeconds: 300,
    targetCount: 10,
    minDifficulty: 1,
    maxDifficulty: 4,
    scoreFactor: 1.15,
    description: '10 formule consecutive in 5 minuti: conta sia la precisione sia la combo!',
  },
  esame: {
    id: 'esame',
    icon: '🎓',
    name: 'Esame di Stato (Avanzato)',
    durationSeconds: 480,
    targetCount: 8,
    minDifficulty: 3,
    maxDifficulty: 5,
    scoreFactor: 1.5,
    description: '8 formule avanzate (potenze, radici, frazioni composte) con bonus x1.5.',
  },
};

export const BIENNIO_TOPICS = new Set([
  'cinematica',
  'dinamica',
  'lavoro, energia e potenza',
  'pressione e fluidostatica',
  'termologia',
  'elettricità',
  'geometria',
  'proporzionalità',
  'algebra',
]);

export const TRIENNIO_TOPICS = new Set([
  'quantità di moto e urti',
  'corpo rigido e gravitazione',
  'idrodinamica',
  'termodinamica',
  'onde e acustica',
  'elettrostatica',
  'magnetostatica',
  'circuiti elettrici',
  'elettromagnetismo',
  'ottica',
  'relatività',
  'fisica moderna',
  'astrofisica',
  'chimica',
]);

export const SCHOOL_LEVELS = {
  biennio: { id: 'biennio', icon: '📘', name: 'Biennio (1°-2° anno)' },
  triennio: { id: 'triennio', icon: '📗', name: 'Triennio (3°-5° anno)' },
  all: { id: 'all', icon: '🌍', name: 'Tutto il Catalogo' },
};

// ---------------------------------------------------------------------------
// 2. Logica Pura: Pool Formule, Combo Streak, Punteggio, Precisione & Hint
// ---------------------------------------------------------------------------

/**
 * Restituisce il moltiplicatore combo streak:
 *  - streak < 2  -> x1
 *  - streak 2..3 -> x2
 *  - streak >= 4 -> x3
 */
export function getComboMultiplier(streak) {
  const s = Math.max(0, Number(streak) || 0);
  if (s >= 4) return 3;
  if (s >= 2) return 2;
  return 1;
}

/**
 * Calcola i punti assegnati per una formula risolta nel torneo.
 */
export function calculateRoundScore({
  difficulty = 2,
  streakAfterSolve = 1,
  modeId = 'blitz90',
  optimalSteps = 2,
  performedSteps = 2,
  mistakesOnFormula = 0,
  usedHint = false,
} = {}) {
  const mode = TOURNAMENT_MODES[modeId] || TOURNAMENT_MODES.blitz90;
  const mult = getComboMultiplier(streakAfterSolve);
  const diffBase = 80 + Math.max(1, Math.min(5, Number(difficulty) || 1)) * 20; // 100..180
  const efficiencyBonus = performedSteps <= Math.max(1, optimalSteps) ? 25 : 0;
  const cleanBonus = mistakesOnFormula === 0 && !usedHint ? 15 : 0;
  const hintPenalty = usedHint ? 0.75 : 1.0;

  const raw = (diffBase + efficiencyBonus + cleanBonus) * mult * mode.scoreFactor * hintPenalty;
  return {
    points: Math.max(10, Math.round(raw)),
    multiplier: mult,
    efficiencyBonus,
    cleanBonus,
  };
}

/**
 * Calcola la percentuale di precisione (0..100).
 */
export function calculateAccuracy(validMoves, totalMoves, solvedCount = 0, skippedCount = 0) {
  const moveDenom = Math.max(0, Number(totalMoves) || 0);
  const roundDenom = Math.max(0, (Number(solvedCount) || 0) + (Number(skippedCount) || 0));
  if (moveDenom === 0 && roundDenom === 0) return 100;

  const moveAcc = moveDenom > 0 ? Math.min(1, Math.max(0, validMoves) / moveDenom) : 1;
  const roundAcc = roundDenom > 0 ? Math.min(1, Math.max(0, solvedCount) / roundDenom) : 1;
  // Combinazione bilanciata: 60% accuratezza mosse + 40% tasso completamento formule
  const combined = moveDenom > 0 && roundDenom > 0
    ? (0.6 * moveAcc + 0.4 * roundAcc)
    : (moveDenom > 0 ? moveAcc : roundAcc);
  return Math.max(0, Math.min(100, Math.round(combined * 100)));
}

/**
 * Formatta i secondi residui come MM:SS.
 */
export function formatCountdown(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = String(Math.floor(s / 60)).padStart(2, '0');
  const secs = String(s % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

/**
 * Verifica se una formula appartiene al livello scolastico richiesto.
 */
export function matchesSchoolLevel(formulaEntry, schoolLevel = 'all') {
  if (!formulaEntry) return false;
  if (schoolLevel === 'all') return true;
  const topic = String(formulaEntry.topic || '').toLowerCase();
  const diff = Number(formulaEntry.difficulty) || 1;
  if (schoolLevel === 'biennio') {
    return BIENNIO_TOPICS.has(topic) && diff <= 3;
  }
  if (schoolLevel === 'triennio') {
    return TRIENNIO_TOPICS.has(topic) || diff >= 3;
  }
  return true;
}

// Cache per evitare ricalcoli costosi su getTournamentPool
const _poolCache = new Map();

/**
 * Restituisce il pool di esercizi validi e risolvibili per una data modalità e livello scolastico.
 */
export function getTournamentPool(modeId = 'blitz90', schoolLevel = 'all') {
  const mode = TOURNAMENT_MODES[modeId] || TOURNAMENT_MODES.blitz90;
  const cacheKey = `${mode.id}|${schoolLevel}`;
  if (_poolCache.has(cacheKey)) {
    return _poolCache.get(cacheKey);
  }

  const candidates = [];

  for (const f of FORMULAS) {
    if (!matchesSchoolLevel(f, schoolLevel)) continue;
    const diff = Number(f.difficulty) || 1;
    if (diff < mode.minDifficulty || diff > mode.maxDifficulty) continue;
    if (!Array.isArray(f.isolate) || f.isolate.length === 0) continue;

    let eq;
    try {
      eq = parseEquation(f.formula);
    } catch {
      continue;
    }

    for (const targetVar of f.isolate) {
      if (isGoalReached(eq, targetVar)) continue;
      // Verifica leggera tramite risolutore (garantisce esercizio davvero risolvibile)
      const sol = solveFormulaSteps(f.formula, targetVar);
      if (!sol || !sol.success || !sol.steps || sol.steps.length === 0) continue;

      // In Blitz 90s evitiamo formule con >6 passaggi per mantenere alto il ritmo
      if (mode.id === 'blitz90' && sol.steps.length > 5) continue;
      // In Esame di Stato privilegiamo esercizi con almeno 3 passaggi
      if (mode.id === 'esame' && sol.steps.length < 3) continue;

      candidates.push({
        formulaEntry: f,
        targetVar,
        optimalSteps: sol.steps.length,
        difficulty: diff,
      });
    }
  }

  // Fallback morbido se la combinazione (es. esame + biennio) ha pochi esercizi
  if (candidates.length < 5) {
    for (const f of FORMULAS) {
      if (schoolLevel !== 'all' && !matchesSchoolLevel(f, schoolLevel)) continue;
      if (!Array.isArray(f.isolate)) continue;
      let eq;
      try {
        eq = parseEquation(f.formula);
      } catch {
        continue;
      }
      for (const targetVar of f.isolate) {
        if (isGoalReached(eq, targetVar)) continue;
        if (candidates.some((c) => c.formulaEntry.id === f.id && c.targetVar === targetVar)) continue;
        const sol = solveFormulaSteps(f.formula, targetVar);
        if (!sol || !sol.success || !sol.steps || sol.steps.length === 0) continue;
        candidates.push({
          formulaEntry: f,
          targetVar,
          optimalSteps: sol.steps.length,
          difficulty: Number(f.difficulty) || 1,
        });
      }
    }
  }

  _poolCache.set(cacheKey, candidates);
  return candidates;
}

/**
 * Estrae il prossimo esercizio del torneo evitando ripetizioni recenti.
 */
export function pickNextTournamentExercise(modeId = 'blitz90', schoolLevel = 'all', usedKeys = new Set()) {
  const pool = getTournamentPool(modeId, schoolLevel);
  if (pool.length === 0) {
    const f = FORMULAS[0];
    return {
      formulaEntry: f,
      targetVar: f.isolate[1] || f.isolate[0],
      optimalSteps: 2,
      difficulty: f.difficulty || 1,
    };
  }
  const unused = pool.filter((c) => !usedKeys.has(`${c.formulaEntry.id}::${c.targetVar}`));
  const source = unused.length > 0 ? unused : pool;
  const idx = Math.floor(Math.random() * source.length);
  return source[idx];
}

/**
 * Costruisce un suggerimento passo-passo chiaro (prossima mossa + intera traiettoria risolutiva)
 * per aiutare lo studente quando sbaglia o salta una formula nel torneo.
 */
export function buildStepByStepHint(currentEq, targetVar, formulaStr = '') {
  let nextActionText = '';
  let nextReason = '';

  if (currentEq && targetVar) {
    try {
      const sug = suggestNextStep(currentEq, targetVar);
      if (sug && sug.found && sug.action) {
        nextActionText = sug.action.label || '';
        nextReason = sug.reason || '';
      }
    } catch (_) {}
  }

  let fullSteps = [];
  let finalPretty = '';
  if (formulaStr && targetVar) {
    try {
      const sol = solveFormulaSteps(formulaStr, targetVar);
      if (sol && sol.success && Array.isArray(sol.steps)) {
        fullSteps = sol.steps.map((st, idx) => ({
          stepNumber: idx + 1,
          ruleName: st.ruleName || st.label || `Passaggio ${idx + 1}`,
          equationText: st.pretty || (st.eq ? toPretty(st.eq, 0) : (st.latex || '')),
        }));
        finalPretty = sol.finalPretty || (sol.finalEq ? toPretty(sol.finalEq, 0) : '');
      }
    } catch (_) {}
  }

  return {
    nextActionText,
    nextReason,
    fullSteps,
    finalPretty,
  };
}

// ---------------------------------------------------------------------------
// 3. Classifica Locale di Classe (localStorage + Copia + Esportazione CSV)
// ---------------------------------------------------------------------------

function getSafeStorage(customStorage) {
  if (customStorage) return customStorage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

export function loadClassLeaderboard(customStorage = null) {
  const store = getSafeStorage(customStorage);
  if (!store) return [];
  try {
    const raw = store.getItem(TOURNAMENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveClassLeaderboard(entries, customStorage = null) {
  const store = getSafeStorage(customStorage);
  if (!store) return false;
  try {
    store.setItem(TOURNAMENT_STORAGE_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

export function clearClassLeaderboard(customStorage = null) {
  const store = getSafeStorage(customStorage);
  if (store) {
    try {
      store.removeItem(TOURNAMENT_STORAGE_KEY);
    } catch (_) {}
  }
  return [];
}

/**
 * Aggiunge un punteggio alla Classifica Locale di Classe, ordina per punteggio decrescente
 * e restituisce la classifica aggiornata + la posizione ottenuta (1-based).
 */
export function recordLeaderboardEntry(entryData, customStorage = null) {
  const list = loadClassLeaderboard(customStorage);
  const mode = TOURNAMENT_MODES[entryData.mode] || TOURNAMENT_MODES.blitz90;
  const lvl = SCHOOL_LEVELS[entryData.schoolLevel] || SCHOOL_LEVELS.all;
  const player = String(entryData.player || 'Studente').trim().slice(0, 28) || 'Studente';

  const record = {
    id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    player,
    mode: mode.id,
    modeLabel: mode.name,
    schoolLevel: lvl.id,
    schoolLevelLabel: lvl.name,
    score: Math.max(0, Math.round(Number(entryData.score) || 0)),
    solved: Math.max(0, Math.floor(Number(entryData.solved) || 0)),
    attempted: Math.max(0, Math.floor(Number(entryData.attempted) || 0)),
    accuracy: Math.max(0, Math.min(100, Math.round(Number(entryData.accuracy) || 0))),
    maxCombo: Math.max(0, Math.floor(Number(entryData.maxCombo) || 0)),
    elapsedSeconds: Math.max(0, Math.floor(Number(entryData.elapsedSeconds) || 0)),
    dateIso: entryData.dateIso || new Date().toISOString(),
  };

  list.push(record);
  list.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.accuracy !== a.accuracy) return b.accuracy - a.accuracy;
    if (b.solved !== a.solved) return b.solved - a.solved;
    return String(b.dateIso).localeCompare(String(a.dateIso));
  });

  const trimmed = list.slice(0, 50);
  saveClassLeaderboard(trimmed, customStorage);
  const rank = trimmed.findIndex((item) => item.id === record.id) + 1;

  return { record, leaderboard: trimmed, rank };
}

function escapeCsvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n;]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Genera CSV RFC-4180 con UTF-8 BOM per apertura diretta in Excel / Google Fogli.
 */
export function generateLeaderboardCsv(entries = []) {
  const headers = [
    'Posizione',
    'Studente',
    'Modalita',
    'Livello',
    'Punteggio',
    'Formule Risolte',
    'Precisione (%)',
    'Max Combo',
    'Tempo (s)',
    'Data',
  ];
  const rows = [headers.map(escapeCsvCell).join(',')];

  entries.forEach((e, idx) => {
    const dateShort = e.dateIso ? String(e.dateIso).slice(0, 16).replace('T', ' ') : '';
    rows.push([
      idx + 1,
      e.player,
      e.modeLabel || e.mode,
      e.schoolLevelLabel || e.schoolLevel,
      e.score,
      e.solved,
      e.accuracy,
      e.maxCombo,
      e.elapsedSeconds,
      dateShort,
    ].map(escapeCsvCell).join(','));
  });

  return '\uFEFF' + rows.join('\r\n');
}

/**
 * Formatta la classifica come testo leggibile pronto per gli appunti del docente.
 */
export function formatLeaderboardText(entries = []) {
  if (!entries.length) {
    return '🏆 Classifica Torneo Formule Inverse — Nessun punteggio registrato.';
  }
  const lines = [
    '🏆 CLASSIFICA TORNEO DI CLASSE — LABORATORIO FORMULE INVERSE',
    '------------------------------------------------------------',
  ];
  entries.forEach((e, idx) => {
    const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
    const dateStr = e.dateIso ? new Date(e.dateIso).toLocaleDateString('it-IT') : '';
    lines.push(
      `${medal} ${e.player} — ${e.score} pt | Risolte: ${e.solved} | Precisione: ${e.accuracy}% | Combo max: ${e.maxCombo} | ${e.modeLabel || e.mode} (${dateStr})`
    );
  });
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 4. Audio WebAudio API per Feedback Torneo
// ---------------------------------------------------------------------------

function playTone(freqs, duration = 0.16, type = 'triangle', volume = 0.11) {
  try {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const actx = new AudioCtx();
    freqs.forEach((freq, i) => {
      const osc = actx.createOscillator();
      const gain = actx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      const start = actx.currentTime + i * 0.075;
      gain.gain.setValueAtTime(volume, start);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(actx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    });
  } catch (_) {}
}

// ---------------------------------------------------------------------------
// 5. Controller Interattivo UI (initTournamentManager)
// ---------------------------------------------------------------------------

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function initTournamentManager(dom, state, handlers = {}) {
  let selectedMode = 'blitz90';
  let selectedSchoolLevel = 'all';
  let soundEnabled = true;
  let leaderboardFilter = 'all';

  let activeRun = null;
  let countdownInterval = null;
  let nextExerciseTimer = null;

  // Carica ultimo nickname studente salvato
  try {
    const savedPlayer = window.localStorage.getItem(TOURNAMENT_PLAYER_KEY);
    if (savedPlayer && dom.tournamentPlayerInput) {
      dom.tournamentPlayerInput.value = savedPlayer;
    }
  } catch (_) {}

  // --- Binding Pulsanti Setup & Modal ---
  if (dom.btnTournament) {
    dom.btnTournament.addEventListener('click', () => openSetupModal('setup'));
  }
  if (dom.btnCloseTournamentModal) {
    dom.btnCloseTournamentModal.addEventListener('click', () => closeSetupModal());
  }
  if (dom.tournamentModalBackdrop) {
    dom.tournamentModalBackdrop.addEventListener('click', (e) => {
      if (e.target === dom.tournamentModalBackdrop) closeSetupModal();
    });
  }
  if (dom.tournamentTabSetup) {
    dom.tournamentTabSetup.addEventListener('click', () => switchModalTab('setup'));
  }
  if (dom.tournamentTabBoard) {
    dom.tournamentTabBoard.addEventListener('click', () => switchModalTab('board'));
  }

  // Selezione modalità (Blitz 90s / Maratona 10 / Esame di Stato)
  document.querySelectorAll('.tournament-mode-card').forEach((card) => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.tournament-mode-card').forEach((c) => {
        c.classList.remove('active');
        c.setAttribute('aria-pressed', 'false');
      });
      card.classList.add('active');
      card.setAttribute('aria-pressed', 'true');
      selectedMode = card.dataset.tmode || 'blitz90';
      updatePoolPreviewCount();
    });
  });

  // Selezione livello scolastico (Biennio / Triennio / Tutto)
  document.querySelectorAll('.tournament-level-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tournament-level-btn').forEach((b) => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      selectedSchoolLevel = btn.dataset.slevel || 'all';
      updatePoolPreviewCount();
    });
  });

  if (dom.tournamentSoundCheckbox) {
    dom.tournamentSoundCheckbox.addEventListener('change', (e) => {
      soundEnabled = !!e.target.checked;
    });
  }

  if (dom.tournamentBtnStart) {
    dom.tournamentBtnStart.addEventListener('click', () => startTournament());
  }

  // --- Controlli HUD Live ---
  if (dom.tournamentBtnHint) {
    dom.tournamentBtnHint.addEventListener('click', () => showStepHintInHud(false));
  }
  if (dom.tournamentBtnSkip) {
    dom.tournamentBtnSkip.addEventListener('click', () => skipCurrentFormula());
  }
  if (dom.tournamentBtnFinish) {
    dom.tournamentBtnFinish.addEventListener('click', () => finishTournament('manual'));
  }
  if (dom.tournamentBtnOpenBoardHud) {
    dom.tournamentBtnOpenBoardHud.addEventListener('click', () => openSetupModal('board'));
  }

  // --- Controlli Classifica ---
  if (dom.tournamentBoardFilter) {
    dom.tournamentBoardFilter.addEventListener('change', (e) => {
      leaderboardFilter = e.target.value || 'all';
      renderLeaderboard();
    });
  }
  if (dom.tournamentBtnCopyBoard) {
    dom.tournamentBtnCopyBoard.addEventListener('click', () => copyLeaderboardToClipboard());
  }
  if (dom.tournamentBtnExportCsv) {
    dom.tournamentBtnExportCsv.addEventListener('click', () => exportLeaderboardCsvFile());
  }
  if (dom.tournamentBtnClearBoard) {
    dom.tournamentBtnClearBoard.addEventListener('click', () => {
      if (confirm(t('tournament.confirm_clear_board'))) {
        clearClassLeaderboard();
        renderLeaderboard();
      }
    });
  }

  // --- Modal Riepilogo Finale ---
  if (dom.tournamentResultClose) {
    dom.tournamentResultClose.addEventListener('click', () => closeResultModal());
  }
  if (dom.tournamentResultBackdrop) {
    dom.tournamentResultBackdrop.addEventListener('click', (e) => {
      if (e.target === dom.tournamentResultBackdrop) closeResultModal();
    });
  }
  if (dom.tournamentBtnPlayAgain) {
    dom.tournamentBtnPlayAgain.addEventListener('click', () => {
      closeResultModal();
      startTournament();
    });
  }
  if (dom.tournamentBtnResultBoard) {
    dom.tournamentBtnResultBoard.addEventListener('click', () => {
      closeResultModal();
      openSetupModal('board');
    });
  }
  if (dom.tournamentBtnCopyResult) {
    dom.tournamentBtnCopyResult.addEventListener('click', () => copyLastResultToClipboard());
  }

  // -------------------------------------------------------------------------
  // Funzioni di Gestione Modal & UI
  // -------------------------------------------------------------------------

  function switchModalTab(tab) {
    const isSetup = tab === 'setup';
    if (dom.tournamentTabSetup) {
      dom.tournamentTabSetup.classList.toggle('active', isSetup);
      dom.tournamentTabSetup.setAttribute('aria-selected', isSetup ? 'true' : 'false');
    }
    if (dom.tournamentTabBoard) {
      dom.tournamentTabBoard.classList.toggle('active', !isSetup);
      dom.tournamentTabBoard.setAttribute('aria-selected', !isSetup ? 'true' : 'false');
    }
    if (dom.tournamentPanelSetup) dom.tournamentPanelSetup.hidden = !isSetup;
    if (dom.tournamentPanelBoard) dom.tournamentPanelBoard.hidden = isSetup;
    if (!isSetup) {
      renderLeaderboard();
    } else {
      updatePoolPreviewCount();
    }
  }

  function openSetupModal(initialTab = 'setup') {
    switchModalTab(initialTab);
    if (dom.tournamentModalBackdrop) {
      dom.tournamentModalBackdrop.hidden = false;
    }
  }

  function closeSetupModal() {
    if (dom.tournamentModalBackdrop) {
      dom.tournamentModalBackdrop.hidden = true;
    }
  }

  function closeResultModal() {
    if (dom.tournamentResultBackdrop) {
      dom.tournamentResultBackdrop.hidden = true;
    }
  }

  function updatePoolPreviewCount() {
    if (!dom.tournamentPoolInfo) return;
    const pool = getTournamentPool(selectedMode, selectedSchoolLevel);
    const mode = TOURNAMENT_MODES[selectedMode] || TOURNAMENT_MODES.blitz90;
    const lvl = SCHOOL_LEVELS[selectedSchoolLevel] || SCHOOL_LEVELS.all;
    dom.tournamentPoolInfo.textContent =
      `${mode.icon} ${mode.name} · ${lvl.name} · ${pool.length} esercizi verificati disponibili`;
  }

  function stopTimers() {
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
    if (nextExerciseTimer) {
      clearTimeout(nextExerciseTimer);
      nextExerciseTimer = null;
    }
  }

  function renderHud() {
    if (!dom.tournamentHud) return;
    const isActive = state.mode === 'tournament' && !!activeRun;
    dom.tournamentHud.hidden = !isActive;
    if (!isActive) return;

    const mode = TOURNAMENT_MODES[activeRun.modeId] || TOURNAMENT_MODES.blitz90;
    const mult = getComboMultiplier(activeRun.streak);
    const accuracy = calculateAccuracy(
      activeRun.validMoves,
      activeRun.totalMoves,
      activeRun.solvedCount,
      activeRun.skippedCount
    );

    if (dom.tournamentHudModeBadge) {
      dom.tournamentHudModeBadge.textContent = `${mode.icon} ${mode.name}`;
    }
    if (dom.tournamentHudPlayer) {
      dom.tournamentHudPlayer.textContent = `👤 ${activeRun.player}`;
    }
    if (dom.tournamentHudTimer) {
      dom.tournamentHudTimer.textContent = `⏱️ ${formatCountdown(activeRun.remainingSeconds)}`;
      dom.tournamentHudTimer.classList.toggle('is-urgent', activeRun.remainingSeconds <= 15);
    }
    if (dom.tournamentHudScore) {
      dom.tournamentHudScore.textContent = `${activeRun.score} pt`;
    }
    if (dom.tournamentHudCombo) {
      dom.tournamentHudCombo.textContent = `🔥 x${mult} (${activeRun.streak})`;
      dom.tournamentHudCombo.dataset.mult = String(mult);
    }
    if (dom.tournamentHudProgress) {
      dom.tournamentHudProgress.textContent = mode.targetCount
        ? `${activeRun.solvedCount + activeRun.skippedCount + 1} / ${mode.targetCount}`
        : `Risolte: ${activeRun.solvedCount}`;
    }
    if (dom.tournamentHudAccuracy) {
      dom.tournamentHudAccuracy.textContent = `${accuracy}%`;
    }
  }

  function clearHintBox() {
    if (dom.tournamentHintBox) {
      dom.tournamentHintBox.hidden = true;
      dom.tournamentHintBox.innerHTML = '';
    }
  }

  function showPointsFlash(text, variant = 'success') {
    if (!dom.tournamentFeedbackBanner) return;
    dom.tournamentFeedbackBanner.textContent = text;
    dom.tournamentFeedbackBanner.className = `tournament-feedback-banner is-${variant}`;
    dom.tournamentFeedbackBanner.hidden = false;
  }

  function hidePointsFlash() {
    if (dom.tournamentFeedbackBanner) {
      dom.tournamentFeedbackBanner.hidden = true;
    }
  }

  function startTournament() {
    stopTimers();
    closeSetupModal();
    closeResultModal();

    const rawPlayer = dom.tournamentPlayerInput ? dom.tournamentPlayerInput.value.trim() : '';
    const player = rawPlayer.slice(0, 28) || 'Studente';
    try {
      window.localStorage.setItem(TOURNAMENT_PLAYER_KEY, player);
    } catch (_) {}

    const mode = TOURNAMENT_MODES[selectedMode] || TOURNAMENT_MODES.blitz90;

    activeRun = {
      player,
      modeId: mode.id,
      schoolLevel: selectedSchoolLevel,
      remainingSeconds: mode.durationSeconds,
      startedAt: Date.now(),
      score: 0,
      streak: 0,
      maxCombo: 0,
      solvedCount: 0,
      skippedCount: 0,
      validMoves: 0,
      totalMoves: 0,
      movesOnCurrent: 0,
      mistakesOnCurrent: 0,
      usedHintOnCurrent: false,
      usedKeys: new Set(),
      currentExercise: null,
      missedLog: [],
      finished: false,
      lastSavedResult: null,
    };

    if (handlers.onTournamentActivated) {
      handlers.onTournamentActivated();
    }

    if (soundEnabled) playTone([440, 554.37, 659.25], 0.14, 'triangle', 0.1);

    loadNextTournamentFormula();

    countdownInterval = setInterval(() => {
      if (!activeRun || activeRun.finished) return;
      activeRun.remainingSeconds -= 1;
      if (activeRun.remainingSeconds <= 10 && activeRun.remainingSeconds > 0 && soundEnabled) {
        playTone([880], 0.06, 'sine', 0.06);
      }
      renderHud();
      if (activeRun.remainingSeconds <= 0) {
        finishTournament('timeout');
      }
    }, 1000);
  }

  function loadNextTournamentFormula() {
    if (!activeRun || activeRun.finished) return;
    clearHintBox();
    hidePointsFlash();

    const ex = pickNextTournamentExercise(activeRun.modeId, activeRun.schoolLevel, activeRun.usedKeys);
    activeRun.currentExercise = ex;
    activeRun.usedKeys.add(`${ex.formulaEntry.id}::${ex.targetVar}`);
    activeRun.movesOnCurrent = 0;
    activeRun.mistakesOnCurrent = 0;
    activeRun.usedHintOnCurrent = false;

    renderHud();
    if (handlers.loadFormula) {
      handlers.loadFormula(ex.formulaEntry, ex.targetVar);
    }
  }

  function showStepHintInHud(isErrorAuto = false) {
    if (!activeRun || !activeRun.currentExercise || !dom.tournamentHintBox) return;
    activeRun.usedHintOnCurrent = true;
    const ex = activeRun.currentExercise;
    const hint = buildStepByStepHint(state.currentEq, ex.targetVar, ex.formulaEntry.formula);

    const stepsHtml = hint.fullSteps.length > 0
      ? `<ol class="tournament-hint-steps">${hint.fullSteps.slice(0, 4).map((st) =>
          `<li><strong>${escapeHtml(st.ruleName)}</strong>: <code>${escapeHtml(st.equationText)}</code></li>`
        ).join('')}</ol>`
      : '';

    const nextLead = hint.nextActionText
      ? `<p class="tournament-hint-lead"><strong>${isErrorAuto ? '💡 Suggerimento dopo errore:' : '💡 Prossimo passaggio:'}</strong> ${escapeHtml(hint.nextActionText)}${hint.nextReason ? ` — <em>${escapeHtml(hint.nextReason)}</em>` : ''}</p>`
      : `<p class="tournament-hint-lead"><strong>💡 Percorso guidato per isolare ${escapeHtml(prettyVar(ex.targetVar))}:</strong></p>`;

    dom.tournamentHintBox.innerHTML = `${nextLead}${stepsHtml}`;
    dom.tournamentHintBox.hidden = false;
  }

  function skipCurrentFormula() {
    if (!activeRun || activeRun.finished || !activeRun.currentExercise) return;
    const ex = activeRun.currentExercise;
    const hint = buildStepByStepHint(state.currentEq, ex.targetVar, ex.formulaEntry.formula);

    activeRun.skippedCount += 1;
    activeRun.streak = 0;
    activeRun.missedLog.push({
      formulaName: ex.formulaEntry.name,
      formulaStr: ex.formulaEntry.formula,
      targetVar: ex.targetVar,
      finalPretty: hint.finalPretty,
      steps: hint.fullSteps,
    });

    if (soundEnabled) playTone([300, 220], 0.16, 'sawtooth', 0.07);

    showPointsFlash(
      `⏭️ Formula saltata — Soluzione: ${hint.finalPretty || ex.formulaEntry.formula} (Combo azzerata)`,
      'warn'
    );
    renderHud();

    const mode = TOURNAMENT_MODES[activeRun.modeId] || TOURNAMENT_MODES.blitz90;
    const completedTotal = activeRun.solvedCount + activeRun.skippedCount;
    if (mode.targetCount && completedTotal >= mode.targetCount) {
      nextExerciseTimer = setTimeout(() => finishTournament('completed'), 1100);
    } else {
      nextExerciseTimer = setTimeout(() => loadNextTournamentFormula(), 1100);
    }
  }

  function onMoveExecuted(isValid) {
    if (state.mode !== 'tournament' || !activeRun || activeRun.finished) return;
    activeRun.totalMoves += 1;
    if (isValid) {
      activeRun.validMoves += 1;
      activeRun.movesOnCurrent += 1;
    } else {
      activeRun.mistakesOnCurrent += 1;
      if (soundEnabled) playTone([220, 180], 0.14, 'sawtooth', 0.08);
      if (activeRun.mistakesOnCurrent >= 2) {
        activeRun.streak = 0;
      }
      showStepHintInHud(true);
    }
    renderHud();
  }

  function onGoalReached() {
    if (state.mode !== 'tournament' || !activeRun || activeRun.finished || !activeRun.currentExercise) return;
    if (activeRun.movesOnCurrent === 0) return;

    const ex = activeRun.currentExercise;
    activeRun.solvedCount += 1;
    activeRun.streak += 1;
    activeRun.maxCombo = Math.max(activeRun.maxCombo, activeRun.streak);

    const res = calculateRoundScore({
      difficulty: ex.difficulty,
      streakAfterSolve: activeRun.streak,
      modeId: activeRun.modeId,
      optimalSteps: ex.optimalSteps,
      performedSteps: activeRun.movesOnCurrent,
      mistakesOnFormula: activeRun.mistakesOnCurrent,
      usedHint: activeRun.usedHintOnCurrent,
    });

    activeRun.score += res.points;

    if (soundEnabled) {
      if (res.multiplier === 3) playTone([523.25, 659.25, 783.99, 1046.5], 0.18, 'triangle', 0.12);
      else if (res.multiplier === 2) playTone([523.25, 659.25, 783.99], 0.16, 'triangle', 0.11);
      else playTone([523.25, 659.25], 0.14, 'triangle', 0.1);
    }

    const comboTag = res.multiplier > 1 ? ` · 🔥 Combo x${res.multiplier}!` : '';
    showPointsFlash(`✅ +${res.points} pt!${comboTag}`, 'success');
    renderHud();

    const mode = TOURNAMENT_MODES[activeRun.modeId] || TOURNAMENT_MODES.blitz90;
    const completedTotal = activeRun.solvedCount + activeRun.skippedCount;
    if (mode.targetCount && completedTotal >= mode.targetCount) {
      nextExerciseTimer = setTimeout(() => finishTournament('completed'), 850);
    } else {
      nextExerciseTimer = setTimeout(() => loadNextTournamentFormula(), 850);
    }
  }

  function finishTournament(reason = 'completed') {
    if (!activeRun || activeRun.finished) return;
    activeRun.finished = true;
    stopTimers();

    const elapsedSeconds = Math.max(1, Math.round((Date.now() - activeRun.startedAt) / 1000));
    const accuracy = calculateAccuracy(
      activeRun.validMoves,
      activeRun.totalMoves,
      activeRun.solvedCount,
      activeRun.skippedCount
    );

    const attempted = activeRun.solvedCount + activeRun.skippedCount;
    let savedInfo = null;
    if (attempted > 0 || activeRun.score > 0) {
      savedInfo = recordLeaderboardEntry({
        player: activeRun.player,
        mode: activeRun.modeId,
        schoolLevel: activeRun.schoolLevel,
        score: activeRun.score,
        solved: activeRun.solvedCount,
        attempted,
        accuracy,
        maxCombo: activeRun.maxCombo,
        elapsedSeconds,
      });
      activeRun.lastSavedResult = savedInfo;
    }

    if (soundEnabled) {
      if (reason === 'timeout') playTone([392, 349.23, 293.66], 0.22, 'triangle', 0.1);
      else playTone([523.25, 659.25, 783.99, 1046.5], 0.22, 'triangle', 0.12);
    }

    showResultModal(reason, elapsedSeconds, accuracy, savedInfo);
    renderHud();
  }

  function showResultModal(reason, elapsedSeconds, accuracy, savedInfo) {
    if (!dom.tournamentResultBackdrop || !activeRun) return;
    const mode = TOURNAMENT_MODES[activeRun.modeId] || TOURNAMENT_MODES.blitz90;
    const lvl = SCHOOL_LEVELS[activeRun.schoolLevel] || SCHOOL_LEVELS.all;

    if (dom.tournamentResultTitle) {
      dom.tournamentResultTitle.textContent =
        reason === 'timeout'
          ? '⏱️ Tempo Scaduto! Risultato Torneo'
          : reason === 'completed'
          ? '🏆 Torneo Completato!'
          : '🏁 Sfida Conclusa!';
    }
    if (dom.tournamentResultSubtitle) {
      const rankBadge = savedInfo && savedInfo.rank > 0 ? ` · Posizione #${savedInfo.rank} in Classifica!` : '';
      dom.tournamentResultSubtitle.textContent = `${activeRun.player} — ${mode.name} (${lvl.name})${rankBadge}`;
    }
    if (dom.tournamentResultStats) {
      dom.tournamentResultStats.innerHTML = `
        <div class="tournament-res-stat"><span>Punteggio</span><strong>${activeRun.score} pt</strong></div>
        <div class="tournament-res-stat"><span>Risolte</span><strong>${activeRun.solvedCount}</strong></div>
        <div class="tournament-res-stat"><span>Precisione</span><strong>${accuracy}%</strong></div>
        <div class="tournament-res-stat"><span>Max Combo</span><strong>🔥 ${activeRun.maxCombo}</strong></div>
        <div class="tournament-res-stat"><span>Tempo</span><strong>${formatCountdown(elapsedSeconds)}</strong></div>
      `;
    }

    if (dom.tournamentResultReview) {
      if (activeRun.missedLog.length > 0) {
        dom.tournamentResultReview.hidden = false;
        dom.tournamentResultReview.innerHTML = `
          <h4>📚 Ripasso Formule Saltate (${activeRun.missedLog.length})</h4>
          <ul class="tournament-review-list">
            ${activeRun.missedLog.map((m) => `
              <li>
                <strong>${escapeHtml(m.formulaName)}</strong> (<code>${escapeHtml(m.formulaStr)}</code> → isola <strong>${escapeHtml(prettyVar(m.targetVar))}</strong>)
                <div class="tournament-review-sol">Soluzione: <code>${escapeHtml(m.finalPretty || '—')}</code></div>
                ${m.steps && m.steps.length ? `<div class="tournament-review-steps">${m.steps.map((s) => `${s.stepNumber}. ${escapeHtml(s.ruleName)} (${escapeHtml(s.equationText)})`).join(' → ')}</div>` : ''}
              </li>
            `).join('')}
          </ul>
        `;
      } else {
        dom.tournamentResultReview.hidden = true;
        dom.tournamentResultReview.innerHTML = '';
      }
    }

    dom.tournamentResultBackdrop.hidden = false;
  }

  function renderLeaderboard() {
    if (!dom.tournamentBoardBody) return;
    const all = loadClassLeaderboard();
    const filtered = leaderboardFilter === 'all'
      ? all
      : all.filter((e) => e.mode === leaderboardFilter);

    if (dom.tournamentBoardCount) {
      dom.tournamentBoardCount.textContent = `${filtered.length} ${filtered.length === 1 ? 'risultato' : 'risultati'}`;
    }

    if (filtered.length === 0) {
      dom.tournamentBoardBody.innerHTML =
        '<tr><td colspan="7" class="tournament-board-empty">Nessun risultato in classifica. Avvia la prima sfida di classe!</td></tr>';
      return;
    }

    dom.tournamentBoardBody.innerHTML = filtered.map((e, idx) => {
      const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}`;
      const dateStr = e.dateIso ? new Date(e.dateIso).toLocaleDateString('it-IT') : '—';
      return `
        <tr>
          <td class="col-rank">${medal}</td>
          <td class="col-player"><strong>${escapeHtml(e.player)}</strong></td>
          <td>${escapeHtml(e.modeLabel || e.mode)}</td>
          <td class="col-score"><strong>${e.score}</strong></td>
          <td>${e.solved}</td>
          <td>${e.accuracy}%</td>
          <td>${escapeHtml(dateStr)}</td>
        </tr>
      `;
    }).join('');
  }

  async function copyLeaderboardToClipboard() {
    const all = loadClassLeaderboard();
    const filtered = leaderboardFilter === 'all' ? all : all.filter((e) => e.mode === leaderboardFilter);
    const txt = formatLeaderboardText(filtered);
    try {
      await navigator.clipboard.writeText(txt);
      if (handlers.showMessage) handlers.showMessage('📋 Classifica copiata negli appunti!', 'success');
    } catch {
      if (handlers.showMessage) handlers.showMessage('Impossibile accedere agli appunti: usa Esporta CSV.', 'info');
    }
  }

  function exportLeaderboardCsvFile() {
    const all = loadClassLeaderboard();
    const filtered = leaderboardFilter === 'all' ? all : all.filter((e) => e.mode === leaderboardFilter);
    const csv = generateLeaderboardCsv(filtered);
    try {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'classifica-torneo-formule-inverse.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      if (handlers.showMessage) handlers.showMessage('📊 File CSV classifica scaricato!', 'success');
    } catch (_) {}
  }

  async function copyLastResultToClipboard() {
    if (!activeRun) return;
    const mode = TOURNAMENT_MODES[activeRun.modeId] || TOURNAMENT_MODES.blitz90;
    const accuracy = calculateAccuracy(
      activeRun.validMoves,
      activeRun.totalMoves,
      activeRun.solvedCount,
      activeRun.skippedCount
    );
    const txt = `🏆 Torneo Formule Inverse — ${activeRun.player} | ${mode.name} | Punteggio: ${activeRun.score} pt | Risolte: ${activeRun.solvedCount} | Precisione: ${accuracy}% | Combo max: ${activeRun.maxCombo}`;
    try {
      await navigator.clipboard.writeText(txt);
      if (handlers.showMessage) handlers.showMessage('📋 Risultato copiato negli appunti!', 'success');
    } catch (_) {}
  }

  function setTournamentModeActive(active) {
    if (!active) {
      stopTimers();
      if (activeRun && !activeRun.finished) {
        activeRun.finished = true;
      }
      if (dom.tournamentHud) dom.tournamentHud.hidden = true;
    } else {
      renderHud();
    }
  }

  updatePoolPreviewCount();

  return {
    openSetupModal,
    closeSetupModal,
    startTournament,
    finishTournament,
    onMoveExecuted,
    onGoalReached,
    setTournamentModeActive,
    isActive: () => !!(activeRun && !activeRun.finished),
  };
}
