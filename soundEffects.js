// soundEffects.js
let audioCtx = null;

function getAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtx) {
        audioCtx = new AudioCtx();
    }
    if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
    }
    return audioCtx;
}

export function unlockAudio() {
    getAudioContext();
}

function playTone(ctx, { freq, startOffset, duration, type = 'sine', peakGain = 0.14 }) {
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
}

export function playCorrectSound(combo = 0) {
    const ctx = getAudioContext();
    if (!ctx) return;

    // コンボ数に応じて音程を少しずつ上げる（最大8半音）
    const semitones = Math.min(8, Math.max(0, combo > 1 ? combo - 1 : 0));
    const pitchMult = Math.pow(2, semitones / 12);

    // ピンポン♪（約0.24秒）
    playTone(ctx, { freq: 659.25 * pitchMult, startOffset: 0, duration: 0.10, type: 'triangle', peakGain: 0.16 });
    playTone(ctx, { freq: 880.0 * pitchMult, startOffset: 0.08, duration: 0.16, type: 'triangle', peakGain: 0.16 });
}

export function playWrongSound() {
    const ctx = getAudioContext();
    if (!ctx) return;

    // ブッブー（約0.26秒）
    playTone(ctx, { freq: 220, startOffset: 0, duration: 0.11, type: 'sawtooth', peakGain: 0.06 });
    playTone(ctx, { freq: 185, startOffset: 0.11, duration: 0.15, type: 'sawtooth', peakGain: 0.06 });
}