// tests/tournament.test.mjs — Test unitari per Modalità Sfida / Torneo di Classe e PWA Offline

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  TOURNAMENT_MODES,
  SCHOOL_LEVELS,
  getComboMultiplier,
  calculateRoundScore,
  calculateAccuracy,
  formatCountdown,
  matchesSchoolLevel,
  getTournamentPool,
  pickNextTournamentExercise,
  buildStepByStepHint,
  loadClassLeaderboard,
  recordLeaderboardEntry,
  clearClassLeaderboard,
  generateLeaderboardCsv,
  formatLeaderboardText,
} from '../js/tournament.js';
import { parseEquation } from '../js/parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

let passed = 0;
let failed = 0;
const failures = [];

function assert(condition, message) {
  if (condition) {
    passed++;
  } else {
    failed++;
    failures.push(message);
    console.error(`  ✗ FAIL: ${message}`);
  }
}

class MockStorage {
  constructor() { this.store = {}; }
  getItem(k) { return Object.prototype.hasOwnProperty.call(this.store, k) ? this.store[k] : null; }
  setItem(k, v) { this.store[k] = String(v); }
  removeItem(k) { delete this.store[k]; }
}

console.log('--- Inizio test unitari per js/tournament.js e PWA Offline ---');

// 1. Configurazione Modalità & Livelli Scolastici
console.log('\n1. Verifica modalità Torneo e livelli scolastici...');
assert(TOURNAMENT_MODES.blitz90.durationSeconds === 90, 'Blitz 90s dura 90 secondi');
assert(TOURNAMENT_MODES.marathon10.targetCount === 10, 'Maratona prevede 10 formule');
assert(TOURNAMENT_MODES.esame.minDifficulty >= 3 && TOURNAMENT_MODES.esame.scoreFactor > 1, 'Esame di Stato è avanzato con bonus');
assert(SCHOOL_LEVELS.biennio && SCHOOL_LEVELS.triennio && SCHOOL_LEVELS.all, 'Livelli Biennio, Triennio e Tutto definiti');

// 2. Moltiplicatore Combo Streak (x1 -> x2 -> x3) e Punteggio
console.log('\n2. Verifica combo streak multiplier e calcolo punteggio...');
assert(getComboMultiplier(0) === 1, 'Streak 0 -> x1');
assert(getComboMultiplier(1) === 1, 'Streak 1 -> x1');
assert(getComboMultiplier(2) === 2, 'Streak 2 -> x2');
assert(getComboMultiplier(3) === 2, 'Streak 3 -> x2');
assert(getComboMultiplier(4) === 3, 'Streak 4 -> x3');
assert(getComboMultiplier(10) === 3, 'Streak 10 -> x3');

const scoreX1 = calculateRoundScore({ difficulty: 2, streakAfterSolve: 1, modeId: 'blitz90', optimalSteps: 2, performedSteps: 2 });
const scoreX2 = calculateRoundScore({ difficulty: 2, streakAfterSolve: 2, modeId: 'blitz90', optimalSteps: 2, performedSteps: 2 });
const scoreX3 = calculateRoundScore({ difficulty: 2, streakAfterSolve: 4, modeId: 'blitz90', optimalSteps: 2, performedSteps: 2 });
assert(scoreX2.points === scoreX1.points * 2, `Combo x2 raddoppia punteggio (${scoreX1.points} -> ${scoreX2.points})`);
assert(scoreX3.points === scoreX1.points * 3, `Combo x3 triplica punteggio (${scoreX1.points} -> ${scoreX3.points})`);

const scoreHint = calculateRoundScore({ difficulty: 2, streakAfterSolve: 1, modeId: 'blitz90', usedHint: true });
assert(scoreHint.points < scoreX1.points, 'Uso suggerimento riduce moderatamente il punteggio');

// 3. Precisione & Formattazione Timer
console.log('\n3. Verifica calcolo precisione e countdown...');
assert(calculateAccuracy(10, 10, 4, 0) === 100, 'Nessun errore / nessun salto = 100%');
assert(calculateAccuracy(5, 10, 2, 2) === 50, '50% mosse valide + 50% risolte = 50%');
assert(formatCountdown(90) === '01:30', '90s -> 01:30');
assert(formatCountdown(5) === '00:05', '5s -> 00:05');
assert(formatCountdown(-3) === '00:00', 'Negativo -> 00:00');

// 4. Filtro Livello Scolastico & Pool Formule Verificate
console.log('\n4. Verifica filtraggio pool formule per modalità e livello...');
assert(matchesSchoolLevel({ topic: 'cinematica', difficulty: 2 }, 'biennio'), 'Cinematica diff 2 appartiene al Biennio');
assert(!matchesSchoolLevel({ topic: 'termodinamica', difficulty: 4 }, 'biennio'), 'Termodinamica diff 4 non appartiene al Biennio');
assert(matchesSchoolLevel({ topic: 'termodinamica', difficulty: 3 }, 'triennio'), 'Termodinamica appartiene al Triennio');

const poolBlitzBiennio = getTournamentPool('blitz90', 'biennio');
const poolMarathonTriennio = getTournamentPool('marathon10', 'triennio');
const poolEsameAll = getTournamentPool('esame', 'all');
assert(poolBlitzBiennio.length >= 10, `Pool Blitz Biennio ricco (${poolBlitzBiennio.length} esercizi)`);
assert(poolMarathonTriennio.length >= 15, `Pool Maratona Triennio ricco (${poolMarathonTriennio.length} esercizi)`);
assert(poolEsameAll.length >= 15, `Pool Esame di Stato ricco (${poolEsameAll.length} esercizi)`);

const picked1 = pickNextTournamentExercise('blitz90', 'biennio', new Set());
assert(picked1 && picked1.formulaEntry && picked1.targetVar && picked1.optimalSteps >= 1, 'pickNextTournamentExercise restituisce un esercizio valido');

// 5. Suggerimento Passo-Passo in caso di errore/salto
console.log('\n5. Verifica generatore suggerimenti passo-passo...');
const eq = parseEquation('P = V^2/R');
const hint = buildStepByStepHint(eq, 'V', 'P = V^2/R');
assert(hint.nextActionText.length > 0, `Suggerimento prossimo passaggio valorizzato ("${hint.nextActionText}")`);
assert(hint.fullSteps.length >= 2, `Percorso risolutivo completo generato (${hint.fullSteps.length} passaggi)`);

// 6. Classifica Locale di Classe (localStorage, ordinamento, testo, CSV)
console.log('\n6. Verifica Classifica Locale di Classe ed esportazione CSV...');
const mockStore = new MockStorage();
assert(loadClassLeaderboard(mockStore).length === 0, 'Classifica inizialmente vuota');

recordLeaderboardEntry({ player: 'Giulia B.', mode: 'blitz90', schoolLevel: 'triennio', score: 420, solved: 3, attempted: 3, accuracy: 95, maxCombo: 3, elapsedSeconds: 90 }, mockStore);
const second = recordLeaderboardEntry({ player: 'Marco R.', mode: 'blitz90', schoolLevel: 'triennio', score: 780, solved: 5, attempted: 5, accuracy: 100, maxCombo: 5, elapsedSeconds: 90 }, mockStore);
recordLeaderboardEntry({ player: 'Luca, "4F"', mode: 'esame', schoolLevel: 'triennio', score: 610, solved: 4, attempted: 5, accuracy: 82, maxCombo: 2, elapsedSeconds: 310 }, mockStore);

const board = loadClassLeaderboard(mockStore);
assert(board.length === 3, 'Classifica contiene 3 record');
assert(board[0].player === 'Marco R.' && second.rank === 1, 'Marco R. è #1 ordinato per punteggio decrescente');
assert(board[1].player === 'Luca, "4F"', 'Luca è #2');
assert(board[2].player === 'Giulia B.', 'Giulia è #3');

const csv = generateLeaderboardCsv(board);
assert(csv.startsWith('\uFEFFPosizione,Studente,'), 'CSV inizia con UTF-8 BOM e header Excel');
assert(csv.includes('"Luca, ""4F"""'), 'CSV fa escaping RFC-4180 di virgole e virgolette');

const txt = formatLeaderboardText(board);
assert(txt.includes('🥇 Marco R.') && txt.includes('780 pt'), 'Testo classifica formattato con medaglie');

clearClassLeaderboard(mockStore);
assert(loadClassLeaderboard(mockStore).length === 0, 'clearClassLeaderboard svuota correttamente la classifica');

// 7. Verifica Integrità PWA (manifest.json, sw.js, icone esistenti > 0 byte)
console.log('\n7. Verifica asset PWA Offline (manifest.json, sw.js, icone)...');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
assert(manifest.display === 'standalone', 'Manifest display standalone');
assert(Array.isArray(manifest.icons) && manifest.icons.length >= 4, 'Manifest definisce le icone PWA');
assert(Array.isArray(manifest.shortcuts) && manifest.shortcuts.some((s) => s.url.includes('tournament')), 'Manifest include scorciatoia Torneo di Classe');

for (const icon of manifest.icons) {
  const p = path.join(root, icon.src);
  assert(fs.existsSync(p) && fs.statSync(p).size > 0, `Icona PWA presente e non vuota: ${icon.src}`);
}

const swCode = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
assert(swCode.includes('formule-inverse-v2.2.0'), 'Service Worker aggiornato a v2.2.0');
assert(swCode.includes('isHtmlRequest') && swCode.includes('./js/bundle.js'), 'Service Worker implementa Network-First HTML + Cache-First bundle');

console.log(`\n========================================`);
console.log(`Totale asserzioni superate: ${passed}`);
if (failed > 0) {
  console.error(`Fallimenti: ${failed}`);
  for (const f of failures) console.error(`- ${f}`);
  process.exit(1);
} else {
  console.log('Tutti i test del Torneo di Classe e PWA Offline sono SUPERATI con successo!');
  process.exit(0);
}
