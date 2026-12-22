// questionBuilder.js
function normalizeCompareText(str) {
    return String(str ?? '').trim().toLowerCase();
}

function shuffle(array) {
    const arr = [...array];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function countDistinctValues(words, field) {
    const set = new Set();
    for (const w of words) {
        const norm = normalizeCompareText(w[field]);
        if (norm) set.add(norm);
    }
    return set.size;
}

export function canBuildChoices(targetPool, fallbackPool, direction = 'word_to_meaning') {
    if (!Array.isArray(targetPool) || targetPool.length === 0) return false;
    const pool = Array.isArray(fallbackPool) && fallbackPool.length > 0 ? fallbackPool : targetPool;
    const hasMeaningChoices = countDistinctValues(pool, 'meaning') >= 3;
    const hasWordChoices = countDistinctValues(pool, 'word') >= 3;

    if (direction === 'word_to_meaning') return hasMeaningChoices;
    if (direction === 'meaning_to_word') return hasWordChoices;
    return hasMeaningChoices || hasWordChoices;
}

function pickDistractors(targetWord, primaryPool, fallbackPool, answerField, count = 2) {
    const targetText = String(targetWord[answerField] ?? '').trim();
    const targetNorm = normalizeCompareText(targetText);
    const targetLen = targetText.length;

    const usedNorms = new Set([targetNorm]);
    const usedIds = new Set([targetWord.id]);
    const picked = [];

    const collectFrom = (pool) => {
        if (!Array.isArray(pool) || picked.length >= count) return;
        const candidates = [];
        for (const item of pool) {
            if (usedIds.has(item.id)) continue;
            const text = String(item[answerField] ?? '').trim();
            const norm = normalizeCompareText(text);
            if (!norm || usedNorms.has(norm)) continue;
            candidates.push({
                id: item.id,
                text,
                norm,
                rank: Math.abs(text.length - targetLen) + Math.random() * 4
            });
        }
        candidates.sort((a, b) => a.rank - b.rank);
        for (const c of candidates) {
            if (picked.length >= count) break;
            if (usedNorms.has(c.norm)) continue;
            usedNorms.add(c.norm);
            usedIds.add(c.id);
            picked.push(c.text);
        }
    };

    collectFrom(primaryPool);
    if (picked.length < count) {
        collectFrom(fallbackPool);
    }
    return picked;
}

export function buildChoiceQuestion(
    word,
    { primaryPool = [], fallbackPool = [], direction = 'word_to_meaning', isRetry = false } = {}
) {
    const pool = fallbackPool.length > 0 ? fallbackPool : primaryPool;
    const canMeaning = countDistinctValues(pool, 'meaning') >= 3;
    const canWord = countDistinctValues(pool, 'word') >= 3;

    let resolvedDir = direction;
    if (direction === 'mix') {
        if (canMeaning && canWord) {
            resolvedDir = Math.random() < 0.5 ? 'word_to_meaning' : 'meaning_to_word';
        } else if (canMeaning) {
            resolvedDir = 'word_to_meaning';
        } else if (canWord) {
            resolvedDir = 'meaning_to_word';
        } else {
            return null;
        }
    }

    const isWordToMeaning = resolvedDir === 'word_to_meaning';
    const promptField = isWordToMeaning ? 'word' : 'meaning';
    const answerField = isWordToMeaning ? 'meaning' : 'word';

    const prompt = String(word[promptField] ?? '').trim();
    const correctAnswer = String(word[answerField] ?? '').trim();
    if (!prompt || !correctAnswer) return null;

    const distractors = pickDistractors(word, primaryPool, pool, answerField, 2);
    if (distractors.length < 2) return null;

    return {
        wordId: word.id,
        kind: isWordToMeaning ? 'choice_word_meaning' : 'choice_meaning_word',
        prompt,
        audioText: String(word.word ?? '').trim(),
        correctAnswer,
        choices: shuffle([correctAnswer, ...distractors]),
        isRetry,
        shownAt: 0
    };
}

export function buildQuestQuestion(
    word,
    { primaryPool = [], fallbackPool = [], listeningEnabled = true, isRetry = false, forceKind = null } = {}
) {
    const pool = fallbackPool.length > 0 ? fallbackPool : primaryPool;
    const canMeaning = countDistinctValues(pool, 'meaning') >= 3;
    const canWord = countDistinctValues(pool, 'word') >= 3;

    const availableKinds = [];
    if (canMeaning) availableKinds.push('choice_word_meaning');
    if (canWord) availableKinds.push('choice_meaning_word');
    if (listeningEnabled && canMeaning && String(word.word ?? '').trim()) {
        availableKinds.push('listening_choice');
    }
    if (availableKinds.length === 0) return null;

    const selectedKind = forceKind && availableKinds.includes(forceKind)
        ? forceKind
        : availableKinds[Math.floor(Math.random() * availableKinds.length)];

    if (selectedKind === 'listening_choice') {
        const correctAnswer = String(word.meaning ?? '').trim();
        const audioText = String(word.word ?? '').trim();
        if (!correctAnswer || !audioText) return null;

        const distractors = pickDistractors(word, primaryPool, pool, 'meaning', 2);
        if (distractors.length < 2) return null;

        return {
            wordId: word.id,
            kind: 'listening_choice',
            prompt: '',
            audioText,
            correctAnswer,
            choices: shuffle([correctAnswer, ...distractors]),
            isRetry,
            shownAt: 0
        };
    }

    const dir = selectedKind === 'choice_word_meaning' ? 'word_to_meaning' : 'meaning_to_word';
    return buildChoiceQuestion(word, {
        primaryPool,
        fallbackPool: pool,
        direction: dir,
        isRetry
    });
}