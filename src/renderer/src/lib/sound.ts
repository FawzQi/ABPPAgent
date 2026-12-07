// Tiny WebAudio cue player: no assets, no dependency.
// ponytail: fixed frequencies, always-on. Add a settings toggle + volume when asked.

export type SoundCue = 'ask' | 'finish'

let ctx: AudioContext | null = null

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext || (window as any).webkitAudioContext
  if (!Ctor) return null
  if (!ctx) {
    try {
      ctx = new Ctor()
    } catch {
      return null
    }
  }
  return ctx
}

function tone(audio: AudioContext, freq: number, start: number, dur: number, gain: number): void {
  const osc = audio.createOscillator()
  const env = audio.createGain()
  osc.type = 'sine'
  osc.frequency.value = freq
  env.gain.setValueAtTime(0.0001, audio.currentTime + start)
  env.gain.exponentialRampToValueAtTime(gain, audio.currentTime + start + 0.015)
  env.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + start + dur)
  osc.connect(env).connect(audio.destination)
  osc.start(audio.currentTime + start)
  osc.stop(audio.currentTime + start + dur + 0.02)
}

export function playCue(cue: SoundCue): void {
  const audio = getCtx()
  if (!audio) return
  try {
    if (audio.state === 'suspended') void audio.resume()
    if (cue === 'ask') {
      tone(audio, 660, 0, 0.16, 0.14)
      tone(audio, 880, 0.2, 0.16, 0.14)
    } else {
      tone(audio, 523.25, 0, 0.14, 0.12)
      tone(audio, 659.25, 0.14, 0.14, 0.12)
      tone(audio, 783.99, 0.28, 0.22, 0.12)
    }
  } catch {
    // Audio is a nicety; never let it break the UI.
  }
}
