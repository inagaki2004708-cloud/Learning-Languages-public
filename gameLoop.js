// gameLoop.js
import { getQuestionPriority } from './memoryEngine.js';
import { buildChoiceQuestion, buildQuestQuestion } from './questionBuilder.js';

export const RUSH_DURATION_MS = 50000;
export const STAR_THRESHOLDS = [1500, 5000, 7500];

const CORRECT_FEEDBACK_MS = 250;
const WRONG_FEEDBACK_MS = 550;

export function calculateStars(score) {
    if (score >= STAR_THRESHOLDS[2]) return 3;
    if (score >= STAR_THRESHOLDS[1]) return 2;
    if (score >= STAR_THRESHOLDS[0]) return 1;
    return 0;
}

export function getLogicalDateString(nowMs = Date.now()) {
    // 朝4時を日付境界とするローカル日付 YYYY-MM-DD
    const shifted = new Date(nowMs - 4 * 3600000);
    const y = shifted.getFullYear();
    const m = String(shifted.getMonth() + 1).padStart(2, '0');
    const d = String(shifted.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

export function computeNextStreak(prevStats, logicalDate) {
    const prevDate = prevStats?.lastStudyDate || null;
    const prevStreak = Number(prevStats?.streakDays) || 0;
    if (prevDate === logicalDate) return Math.max(1, prevStreak);

    const [y, m, d] = logicalDate.split('-').map(Number);
    const yesterday = new Date(y, m - 1, d - 1);
    const yesterdayStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    return prevDate === yesterdayStr ? prevStreak + 1 : 1;
}

export class RushGameLoop {
    constructor(callbacks = {}) {
        this.callbacks = callbacks;
        this.state = 'IDLE'; // IDLE | RUNNING | FEEDBACK | RESULT
        this.targetPool = [];
        this.fallbackPool = [];
        this.direction = 'word_to_meaning';
        this.durationMs = RUSH_DURATION_MS;
        this.endTime = 0;
        this.tickTimerId = null;
        this.feedbackTimerId = null;

        this.deck = [];
        this.lastWordId = null;
        this.currentWord = null;
        this.currentQuestion = null;

        this.score = 0;
        this.combo = 0;
        this.maxCombo = 0;
        this.answeredCount = 0;
        this.correctCount = 0;
        this.totalResponseMs = 0;
        this.mistakeMap = new Map();
    }

    start({ targetPool, fallbackPool = [], direction = 'word_to_meaning', durationMs = RUSH_DURATION_MS }) {
        this.abort();
        this.targetPool = [...targetPool];
        this.fallbackPool = fallbackPool.length > 0 ? [...fallbackPool] : [...targetPool];
        this.direction = direction;
        this.durationMs = durationMs;

        this.deck = [];
        this.lastWordId = null;
        this.currentWord = null;
        this.currentQuestion = null;

        this.score = 0;
        this.combo = 0;
        this.maxCombo = 0;
        this.answeredCount = 0;
        this.correctCount = 0;
        this.totalResponseMs = 0;
        this.mistakeMap.clear();

        this.state = 'RUNNING';
        this.endTime = performance.now() + this.durationMs;
        this.tickTimerId = setInterval(() => this._handleTick(), 100);
        this._handleTick();
        this._showNextQuestion();
    }

    abort() {
        if (this.tickTimerId !== null) {
            clearInterval(this.tickTimerId);
            this.tickTimerId = null;
        }
        if (this.feedbackTimerId !== null) {
            clearTimeout(this.feedbackTimerId);
            this.feedbackTimerId = null;
        }
        this.state = 'IDLE';
        this.currentQuestion = null;
        this.currentWord = null;
    }

    _clearTimers() {
        if (this.tickTimerId !== null) {
            clearInterval(this.tickTimerId);
            this.tickTimerId = null;
        }
        if (this.feedbackTimerId !== null) {
            clearTimeout(this.feedbackTimerId);
            this.feedbackTimerId = null;
        }
    }

    _handleTick() {
        if (this.state !== 'RUNNING' && this.state !== 'FEEDBACK') return;
        const remainingMs = Math.max(0, this.endTime - performance.now());
        this.callbacks.onTick?.({ remainingMs, durationMs: this.durationMs });
        if (remainingMs <= 0) {
            this._finish();
        }
    }

    _createDeck() {
        const nowMs = Date.now();
        return this.targetPool
            .map(word => ({
                word,
                rank: getQuestionPriority(word, nowMs) + Math.random() * 40
            }))
            .sort((a, b) => b.rank - a.rank)
            .map(item => item.word);
    }

    _pickNextWord() {
        if (this.targetPool.length === 0) return null;
        if (this.deck.length === 0) {
            this.deck = this._createDeck();
            if (this.deck.length > 1 && this.deck[0].id === this.lastWordId) {
                const swapIdx = 1 + Math.floor(Math.random() * (this.deck.length - 1));
                [this.deck[0], this.deck[swapIdx]] = [this.deck[swapIdx], this.deck[0]];
            }
        }
        const word = this.deck.shift();
        this.lastWordId = word.id;
        return word;
    }

    _showNextQuestion() {
        if (this.state !== 'RUNNING') return;

        let question = null;
        let word = null;
        const maxAttempts = Math.max(3, this.targetPool.length * 2);

        for (let i = 0; i < maxAttempts; i++) {
            const candidate = this._pickNextWord();
            if (!candidate) break;
            const built = buildChoiceQuestion(candidate, {
                primaryPool: this.targetPool,
                fallbackPool: this.fallbackPool,
                direction: this.direction,
                isRetry: false
            });
            if (built) {
                word = candidate;
                question = built;
                break;
            }
        }

        if (!question || !word) {
            this._finish();
            return;
        }

        question.shownAt = performance.now();
        this.currentWord = word;
        this.currentQuestion = question;

        this.callbacks.onQuestion?.({
            question,
            score: this.score,
            combo: this.combo,
            answeredCount: this.answeredCount
        });
    }

    answer(choiceIndex) {
        if (this.state !== 'RUNNING' || !this.currentQuestion || !this.currentWord) return;

        const nowPerf = performance.now();
        if (nowPerf >= this.endTime) {
            this._finish();
            return;
        }

        const q = this.currentQuestion;
        const selectedChoice = q.choices[choiceIndex];
        if (selectedChoice === undefined) return;

        this.state = 'FEEDBACK';
        const isCorrect = selectedChoice === q.correctAnswer;
        const responseMs = Math.max(0, Math.round(nowPerf - q.shownAt));

        this.answeredCount += 1;
        this.totalResponseMs += responseMs;

        let pointsEarned = 0;
        if (isCorrect) {
            this.correctCount += 1;
            this.combo += 1;
            if (this.combo > this.maxCombo) this.maxCombo = this.combo;

            const basePoints = 200;
            const speedBonus = Math.max(0, Math.round((3000 - responseMs) / 30));
            const comboMult = Math.min(2.5, 1.0 + 0.1 * this.combo);
            pointsEarned = Math.round((basePoints + speedBonus) * comboMult);
            this.score += pointsEarned;
        } else {
            this.combo = 0;
            if (!this.mistakeMap.has(q.wordId)) {
                this.mistakeMap.set(q.wordId, {
                    wordId: q.wordId,
                    word: this.currentWord.word,
                    meaning: this.currentWord.meaning
                });
            }
        }

        this.callbacks.onAnswerProcessed?.({
            word: this.currentWord,
            isCorrect,
            responseMs,
            isRetry: false
        });

        this.callbacks.onFeedback?.({
            choiceIndex,
            isCorrect,
            selectedChoice,
            correctAnswer: q.correctAnswer,
            pointsEarned,
            combo: this.combo,
            score: this.score,
            word: this.currentWord
        });

        const delay = isCorrect ? CORRECT_FEEDBACK_MS : WRONG_FEEDBACK_MS;
        this.feedbackTimerId = setTimeout(() => {
            this.feedbackTimerId = null;
            if (this.state !== 'FEEDBACK') return;
            if (performance.now() >= this.endTime) {
                this._finish();
            } else {
                this.state = 'RUNNING';
                this._showNextQuestion();
            }
        }, delay);
    }

    _finish() {
        if (this.state === 'RESULT' || this.state === 'IDLE') return;
        this._clearTimers();
        this.state = 'RESULT';

        const accuracy = this.answeredCount > 0
            ? Math.round((this.correctCount / this.answeredCount) * 100)
            : 0;
        const avgResponseMs = this.answeredCount > 0
            ? Math.round(this.totalResponseMs / this.answeredCount)
            : 0;
        const bpEarned = this.answeredCount === 0
            ? 0
            : Math.max(5, this.correctCount * 2 + Math.round(this.score / 500));

        this.callbacks.onFinish?.({
            score: this.score,
            stars: calculateStars(this.score),
            answeredCount: this.answeredCount,
            correctCount: this.correctCount,
            accuracy,
            maxCombo: this.maxCombo,
            avgResponseMs,
            mistakes: Array.from(this.mistakeMap.values()),
            durationMs: this.durationMs,
            bpEarned
        });
    }
}

export const QUEST_DEFAULT_SIZE = 8;
const QUEST_CORRECT_FEEDBACK_MS = 450;

export class QuestGameLoop {
    constructor(callbacks = {}) {
        this.callbacks = callbacks;
        this.state = 'IDLE'; // IDLE | RUNNING | FEEDBACK | WAITING_NEXT | RESULT
        this.targetPool = [];
        this.fallbackPool = [];
        this.listeningEnabled = true;

        this.mainQueue = [];
        this.retryQueue = [];
        this.phase = 'MAIN'; // MAIN | RETRY

        this.initialCount = 0;
        this.mainDoneCount = 0;
        this.firstTryCorrect = 0;
        this.totalAttempts = 0;
        this.retryAttempts = 0;
        this.totalResponseMs = 0;
        this.mistakeMap = new Map();

        this.currentEntry = null;
        this.currentQuestion = null;
        this.feedbackTimerId = null;
    }

    start({ targetPool, fallbackPool = [], maxQuestions = QUEST_DEFAULT_SIZE, listeningEnabled = true }) {
        this.abort();
        this.targetPool = [...targetPool];
        this.fallbackPool = fallbackPool.length > 0 ? [...fallbackPool] : [...targetPool];
        this.listeningEnabled = Boolean(listeningEnabled);

        const nowMs = Date.now();
        const ranked = this.targetPool
            .map(word => ({
                word,
                rank: getQuestionPriority(word, nowMs) + Math.random() * 12
            }))
            .sort((a, b) => b.rank - a.rank)
            .slice(0, Math.max(1, Math.min(maxQuestions, this.targetPool.length)))
            .map(item => item.word);

        for (let i = ranked.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [ranked[i], ranked[j]] = [ranked[j], ranked[i]];
        }

        this.mainQueue = ranked.map(word => ({ word, isRetry: false, forceKind: null }));
        this.retryQueue = [];
        this.phase = 'MAIN';

        this.initialCount = this.mainQueue.length;
        this.mainDoneCount = 0;
        this.firstTryCorrect = 0;
        this.totalAttempts = 0;
        this.retryAttempts = 0;
        this.totalResponseMs = 0;
        this.mistakeMap.clear();

        this.state = 'RUNNING';
        this._showNextQuestion();
    }

    setListeningEnabled(enabled) {
        this.listeningEnabled = Boolean(enabled);
    }

    abort() {
        if (this.feedbackTimerId !== null) {
            clearTimeout(this.feedbackTimerId);
            this.feedbackTimerId = null;
        }
        this.state = 'IDLE';
        this.currentEntry = null;
        this.currentQuestion = null;
    }

    _buildEntryQuestion(entry) {
        return buildQuestQuestion(entry.word, {
            primaryPool: this.targetPool,
            fallbackPool: this.fallbackPool,
            listeningEnabled: this.listeningEnabled,
            isRetry: entry.isRetry,
            forceKind: entry.forceKind
        });
    }

    _showNextQuestion() {
        if (this.state !== 'RUNNING') return;

        while (true) {
            if (this.mainQueue.length > 0) {
                this.phase = 'MAIN';
                const entry = this.mainQueue.shift();
                const q = this._buildEntryQuestion(entry);
                if (q) {
                    this._present(entry, q);
                    return;
                }
                this.initialCount = Math.max(0, this.initialCount - 1);
                continue;
            }

            if (this.retryQueue.length > 0) {
                const enteringRetry = this.phase !== 'RETRY';
                this.phase = 'RETRY';
                if (enteringRetry) {
                    this.callbacks.onRetryPhaseStart?.({ remaining: this.retryQueue.length });
                }
                const entry = this.retryQueue.shift();
                const q = this._buildEntryQuestion(entry);
                if (q) {
                    this._present(entry, q);
                    return;
                }
                continue;
            }

            this._finish();
            return;
        }
    }

    _present(entry, question) {
        question.shownAt = performance.now();
        this.currentEntry = entry;
        this.currentQuestion = question;

        this.callbacks.onQuestion?.({
            question,
            word: entry.word,
            phase: this.phase,
            mainDoneCount: this.mainDoneCount,
            initialCount: this.initialCount,
            retryRemaining: this.retryQueue.length + (this.phase === 'RETRY' ? 1 : 0)
        });
    }

    answer(choiceIndex) {
        if (this.state !== 'RUNNING' || !this.currentQuestion || !this.currentEntry) return;

        const q = this.currentQuestion;
        const entry = this.currentEntry;
        const selectedChoice = q.choices[choiceIndex];
        if (selectedChoice === undefined) return;

        const isCorrect = selectedChoice === q.correctAnswer;
        const responseMs = Math.max(0, Math.round(performance.now() - q.shownAt));

        this.totalAttempts += 1;
        this.totalResponseMs += responseMs;
        if (entry.isRetry) {
            this.retryAttempts += 1;
        } else {
            this.mainDoneCount += 1;
            if (isCorrect) this.firstTryCorrect += 1;
        }

        if (!isCorrect) {
            if (!this.mistakeMap.has(q.wordId)) {
                this.mistakeMap.set(q.wordId, {
                    wordId: q.wordId,
                    word: entry.word.word,
                    meaning: entry.word.meaning,
                    retryCleared: false
                });
            }
            this.retryQueue.push({
                word: entry.word,
                isRetry: true,
                forceKind: null
            });
        } else if (entry.isRetry && this.mistakeMap.has(q.wordId)) {
            this.mistakeMap.get(q.wordId).retryCleared = true;
        }

        this.callbacks.onAnswerProcessed?.({
            word: entry.word,
            isCorrect,
            responseMs,
            isRetry: entry.isRetry
        });

        this.state = isCorrect ? 'FEEDBACK' : 'WAITING_NEXT';

        this.callbacks.onFeedback?.({
            choiceIndex,
            isCorrect,
            selectedChoice,
            correctAnswer: q.correctAnswer,
            word: entry.word,
            question: q,
            phase: this.phase,
            retryQueueLength: this.retryQueue.length,
            requiresManualNext: !isCorrect
        });

        if (isCorrect) {
            this.feedbackTimerId = setTimeout(() => {
                this.feedbackTimerId = null;
                if (this.state !== 'FEEDBACK') return;
                this.state = 'RUNNING';
                this._showNextQuestion();
            }, QUEST_CORRECT_FEEDBACK_MS);
        }
    }

    advance() {
        if (this.state !== 'WAITING_NEXT') return;
        this.state = 'RUNNING';
        this._showNextQuestion();
    }

    _finish() {
        if (this.state === 'RESULT' || this.state === 'IDLE') return;
        if (this.feedbackTimerId !== null) {
            clearTimeout(this.feedbackTimerId);
            this.feedbackTimerId = null;
        }
        this.state = 'RESULT';
        this.currentEntry = null;
        this.currentQuestion = null;

        const accuracy = this.initialCount > 0
            ? Math.round((this.firstTryCorrect / this.initialCount) * 100)
            : 0;
        const avgResponseMs = this.totalAttempts > 0
            ? Math.round(this.totalResponseMs / this.totalAttempts)
            : 0;
        const isPerfect = this.initialCount > 0 && this.firstTryCorrect === this.initialCount;
        const bpEarned = this.initialCount === 0
            ? 0
            : 10 + this.firstTryCorrect * 3 + (isPerfect ? 5 : 0);

        this.callbacks.onFinish?.({
            initialCount: this.initialCount,
            firstTryCorrect: this.firstTryCorrect,
            totalAttempts: this.totalAttempts,
            retryAttempts: this.retryAttempts,
            accuracy,
            avgResponseMs,
            isPerfect,
            mistakes: Array.from(this.mistakeMap.values()),
            bpEarned
        });
    }
}