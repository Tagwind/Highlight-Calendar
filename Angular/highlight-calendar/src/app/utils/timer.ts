/** Seconds left as a clock: "4:05", or "1:04:05" once it is an hour or more. Counts up to the next whole second. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** A length in words for the quick picks and screen readers: "30 sec", "5 min", "1 hr 30 min". */
export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts = [h && `${h} hr`, m && `${m} min`, s && `${s} sec`].filter(Boolean);
  return parts.length ? parts.join(' ') : '0 sec';
}

let audio: AudioContext | null = null;

/**
 * A short, cheerful three-note chime, made on the spot (no sound file to load). Browsers allow sound only after the
 * page has been touched; on a wall calendar it always has been, and when it hasn't this quietly does nothing.
 */
export function playChime() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
    const start = audio.currentTime;
    [784, 988, 1319].forEach((freq, i) => {
      const at = start + i * 0.16;
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
      osc.connect(gain).connect(audio!.destination);
      osc.start(at);
      osc.stop(at + 0.5);
    });
  } catch {
    /* no audio here: the alarm still shows */
  }
}
