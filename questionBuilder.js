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
// Phase 4: スペル入力用ヘルパー
export function canBuildSpell(targetPool) {
    if (!Array.isArray(targetPool) || targetPool.length === 0) return false;
    return targetPool.some(w => String(w.word ?? '').trim() && String(w.meaning ?? '').trim());
}

export function normalizeSpellInput(str) {
    return String(str ?? '')
        .normalize('NFC')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\s\u3000]+/g, ' ')
        .trim()
        .replace(/[.!?。！？]+$/g, '')
        .toLowerCase();
}

export function stripDiacritics(str) {
    return normalizeSpellInput(str)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .normalize('NFC');
}

export function getAcceptedSpellAnswers(wordText) {
    const full = String(wordText ?? '').trim();
    if (!full) return [];
    const answers = [full];
    // 末尾の括弧補足（例: "苹果 (píngguǒ)" の "(píngguǒ)"）を除いた本体も正解として許容
    const stripped = full.replace(/\s*[（(][^）)]*[）)]\s*$/, '').trim();
    if (stripped && stripped !== full) {
        answers.push(stripped);
    }
    return answers;
}

function levenshteinDistance(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const prev = new Array(n + 1);
    const curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
        curr[0] = i;
        for (let j = 1; j <= n; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        }
        for (let j = 0; j <= n; j++) prev[j] = curr[j];
    }
    return prev[n];
}

export function evaluateSpellAnswer(userInput, acceptedAnswers = []) {
    const normInput = normalizeSpellInput(userInput);
    const primary = acceptedAnswers[0] || '';
    if (!normInput) {
        return { result: 'empty', isCorrect: false, reason: 'empty', distance: Infinity, matchedAnswer: primary };
    }

    for (const ans of acceptedAnswers) {
        if (normInput === normalizeSpellInput(ans)) {
            return { result: 'correct', isCorrect: true, reason: 'exact', distance: 0, matchedAnswer: ans };
        }
    }

    const plainInput = stripDiacritics(normInput);
    for (const ans of acceptedAnswers) {
        if (plainInput === stripDiacritics(ans)) {
            return { result: 'close', isCorrect: false, reason: 'diacritic', distance: 0, matchedAnswer: ans };
        }
    }

    let bestDist = Infinity;
    let bestAns = primary;
    for (const ans of acceptedAnswers) {
        const normAns = normalizeSpellInput(ans);
        const d = levenshteinDistance(normInput, normAns);
        if (d < bestDist) {
            bestDist = d;
            bestAns = ans;
        }
    }

    const targetLen = Array.from(normalizeSpellInput(bestAns)).length;
    if (bestDist === 1 && targetLen >= 4) {
        return { result: 'close', isCorrect: false, reason: 'typo', distance: 1, matchedAnswer: bestAns };
    }
    return { result: 'wrong', isCorrect: false, reason: 'mismatch', distance: bestDist, matchedAnswer: bestAns };
}

export function createSpellHint(answer, revealLevel = 0) {
    const parts = String(answer ?? '').trim().split(/\s+/).filter(Boolean);
    return parts.map(part => {
        const chars = Array.from(part);
        let revealed = 0;
        return chars.map(ch => {
            if (/[-'’.,!?/]/.test(ch)) return ch;
            const show = revealed < revealLevel;
            revealed += 1;
            return show ? ch : '_';
        }).join(' ');
    }).join('   ');
}

export function buildSpellQuestion(word, { isRetry = false } = {}) {
    const answer = String(word?.word ?? '').trim();
    const prompt = String(word?.meaning ?? '').trim();
    if (!answer || !prompt) return null;

    const acceptedAnswers = getAcceptedSpellAnswers(answer);
    const hintBase = acceptedAnswers.length > 1 ? acceptedAnswers[1] : answer;
    return {
        wordId: word.id,
        kind: 'spell_input',
        prompt,
        answer,
        hintBase,
        acceptedAnswers,
        audioText: answer,
        isRetry,
        shownAt: 0
    };
}