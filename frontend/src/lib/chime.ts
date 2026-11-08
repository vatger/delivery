let ctx: AudioContext | undefined;

/** Single cabin-chime "ding", synthesized (no sound file). */
export function playChime() {
  ctx ??= new AudioContext();
  // browsers start the context suspended until the first user gesture on the page
  void ctx.resume();
  const t0 = ctx.currentTime;
  // fundamental plus a faint octave for the bell character
  for (const [freq, peak] of [
    [880, 0.25],
    [1760, 0.05],
  ]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.2);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + 1.25);
  }
}
