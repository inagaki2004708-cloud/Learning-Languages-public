// memoryEngine.js
const MS_PER_HOUR = 3600000;
const MIN_HALF_LIFE = 12;
const MAX_HALF_LIFE = 2160;
const RAPID_REPEAT_MS = 5 * 60 * 1000;

const MODE_WEIGHTS = {
    quest_spell: 1.0,
    card: 0.9,
    quest_choice: 0.85,
    rush_3choice: 0.7
};

export const BUCKET_META = {
    mastered:  { label: '定着',     color: '#28a745' },
    shaky:     { label: 'うろ覚え', color: '#17a2b8' },
    fading:    { label: '忘れかけ', color: '#ffc107' },
    weak:      { label: '苦手',     color: '#dc3545' },
    unlearned: { label: '未学習',   color: '#6c757d' }
};

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

export function toMillis(ts) {
    if (ts == null) return null;
    if (typeof ts === 'number') return Number.isFinite(ts) ? ts : null;
    if (ts instanceof Date) return ts.getTime();
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
    return null;
}

function nextHalfLife(current) {
    const h = Math.max(MIN_HALF_LIFE, Number(current) || MIN_HALF_LIFE);
    if (h < 24) return 24;
    if (h < 72) return 72;
    if (h < 168) return 168;
    if (h < 336) return 336;
    return Math.min(MAX_HALF_LIFE, Math.round(h * 2));
}

export function createInitialMemoryFields() {
    return {
        status: 'unlearned',
        reviewCount: 0,
        correctCount: 0,
        memoryScore: 0,
        halfLifeHours: MIN_HALF_LIFE,
        streak: 0,
        avgResponseMs: null,
        lastReviewedAt: null,
        lastWrongAt: null
    };
}

export function normalizeWord(raw) {
    const status = raw.status || 'unlearned';
    const reviewCount = Number.isFinite(raw.reviewCount) ? raw.reviewCount : 0;
    const correctCount = Number.isFinite(raw.correctCount) ? raw.correctCount : 0;

    const defaultScore = status === 'correct' ? 60 : status === 'wrong' ? 20 : 0;
    const defaultHalfLife = status === 'correct' ? 48 : MIN_HALF_LIFE;
    const defaultStreak = status === 'correct' ? 1 : 0;

    const memoryScore = Number.isFinite(raw.memoryScore)
        ? clamp(raw.memoryScore, 0, 100)
        : defaultScore;
    const halfLifeHours = Number.isFinite(raw.halfLifeHours)
        ? clamp(raw.halfLifeHours, MIN_HALF_LIFE, MAX_HALF_LIFE)
        : defaultHalfLife;
    const streak = Number.isFinite(raw.streak) ? Math.max(0, raw.streak) : defaultStreak;
    const avgResponseMs = Number.isFinite(raw.avgResponseMs) ? raw.avgResponseMs : null;

    const lastReviewedAt = raw.lastReviewedAt !== undefined
        ? raw.lastReviewedAt
        : (reviewCount > 0 ? (raw.updatedAt || null) : null);

    const lastWrongAt = raw.lastWrongAt !== undefined
        ? raw.lastWrongAt
        : (status === 'wrong' ? (raw.updatedAt || null) : null);

    return {
        ...raw,
        category: raw.category || 'cat_default',
        status,
        reviewCount,
        correctCount,
        memoryScore,
        halfLifeHours,
        streak,
        avgResponseMs,
        lastReviewedAt,
        lastWrongAt
    };
}

export function computeEffectiveMemory(word, nowMs = Date.now()) {
    const lastMs = toMillis(word.lastReviewedAt);
    if (!lastMs || (word.reviewCount || 0) === 0) return 0;

    const elapsedHours = Math.max(0, (nowMs - lastMs) / MS_PER_HOUR);
    const halfLife = Math.max(MIN_HALF_LIFE, Number(word.halfLifeHours) || MIN_HALF_LIFE);
    const base = clamp(Number(word.memoryScore) || 0, 0, 100);
    return base * Math.pow(2, -elapsedHours / halfLife);
}

export function classifyWord(word, nowMs = Date.now()) {
    if ((word.reviewCount || 0) === 0 || !toMillis(word.lastReviewedAt)) {
        return 'unlearned';
    }
    const eff = computeEffectiveMemory(word, nowMs);
    const base = Number(word.memoryScore) || 0;

    if ((word.streak || 0) === 0 || (base < 60 && eff < 35)) return 'weak';
    if (base >= 60 && eff < 70 && (base - eff) >= 12) return 'fading';
    if (eff < 80) return 'shaky';
    return 'mastered';
}

export function applyReviewResult(
    word,
    { isCorrect, mode = 'card', responseMs = null, isRetry = false, nowMs = Date.now() }
) {
    const weight = MODE_WEIGHTS[mode] ?? 0.9;
    let speedFactor = 1.0;
    if (mode !== 'card' && Number.isFinite(responseMs)) {
        if (responseMs <= 1500) speedFactor = 1.15;
        else if (responseMs > 4000) speedFactor = 0.85;
    }

    const currentEff = computeEffectiveMemory(word, nowMs);
    const lastMs = toMillis(word.lastReviewedAt);
    const isRapidRepeat = lastMs !== null && (nowMs - lastMs) < RAPID_REPEAT_MS;
    const nowDate = new Date(nowMs);

    let memoryScore;
    let halfLifeHours = Number(word.halfLifeHours) || MIN_HALF_LIFE;
    let streak = Number(word.streak) || 0;
    let status;
    let lastWrongAt = word.lastWrongAt ?? null;

    if (isCorrect) {
        const suppressGrowth = isRetry || isRapidRepeat;
        const delta = (100 - currentEff) * 0.45 * weight * speedFactor * (suppressGrowth ? 0.25 : 1);
        memoryScore = clamp(Math.round(currentEff + delta), 0, 100);
        if (!suppressGrowth) {
            streak += 1;
            halfLifeHours = nextHalfLife(halfLifeHours);
        }
        status = 'correct';
    } else {
        memoryScore = Math.max(5, Math.round(currentEff * 0.4));
        streak = 0;
        halfLifeHours = MIN_HALF_LIFE;
        status = 'wrong';
        lastWrongAt = nowDate;
    }

    let avgResponseMs = Number.isFinite(word.avgResponseMs) ? word.avgResponseMs : null;
    if (Number.isFinite(responseMs) && responseMs >= 0) {
        avgResponseMs = avgResponseMs === null
            ? Math.round(responseMs)
            : Math.round(avgResponseMs * 0.7 + responseMs * 0.3);
    }

    return {
        status,
        reviewCount: (word.reviewCount || 0) + 1,
        correctCount: (word.correctCount || 0) + (isCorrect ? 1 : 0),
        memoryScore,
        halfLifeHours,
        streak,
        avgResponseMs,
        lastReviewedAt: nowDate,
        lastWrongAt,
        updatedAt: nowDate
    };
}

export function countByBucket(words, nowMs = Date.now()) {
    const counts = { mastered: 0, shaky: 0, fading: 0, weak: 0, unlearned: 0 };
    for (const w of words) {
        counts[classifyWord(w, nowMs)] += 1;
    }
    return counts;
}

export function filterByBucket(words, bucket, nowMs = Date.now()) {
    if (!bucket || bucket === 'cat-all' || bucket === 'all') return [...words];
    if (bucket === 'due') {
        return words.filter(w => {
            const b = classifyWord(w, nowMs);
            return b === 'weak' || b === 'fading';
        });
    }
    return words.filter(w => classifyWord(w, nowMs) === bucket);
}

export function getQuestionPriority(word, nowMs = Date.now()) {
    const bucket = classifyWord(word, nowMs);
    if (bucket === 'weak') return 100;
    if (bucket === 'fading') return 80 + (70 - computeEffectiveMemory(word, nowMs));
    if (bucket === 'unlearned') return 50;
    if (bucket === 'shaky') return 30;
    return 5;
}

export function sortByPriority(words, nowMs = Date.now()) {
    return [...words].sort((a, b) => getQuestionPriority(b, nowMs) - getQuestionPriority(a, nowMs));
}