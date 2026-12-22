// gameLoop.js
import { getQuestionPriority } from './memoryEngine.js';
import { buildChoiceQuestion } from './questionBuilder.js';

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