// Simple audio synthesis using Web Audio API
const audioContexts = new Map<string, AudioContext>();

function getAudioContext(key: string): AudioContext {
  if (!audioContexts.has(key)) {
    audioContexts.set(key, new AudioContext());
  }
  return audioContexts.get(key)!;
}

function playTone(context: AudioContext, frequency: number, duration: number, type: 'sine' | 'square' | 'sawtooth' | 'triangle' = 'sine', volume: number = 0.3): void {
  if (context.state === 'suspended') {
    context.resume();
  }
  const oscillator = context.createOscillator();
  const gainNode = context.createGain();
  oscillator.type = type;
  oscillator.frequency.value = frequency;
  gainNode.gain.value = volume;
  oscillator.connect(gainNode);
  gainNode.connect(context.destination);
  oscillator.start();
  oscillator.stop(context.currentTime + duration);
}

export function playSound(key: string, config?: { sampleRate?: number; volume?: number }): void {
  const audioContext = getAudioContext(key);
  const volume = config?.volume ?? 0.3;

  // Different sounds for different events
  switch (key) {
    case 'question': {
      // Pleasant rising tone for question asked
      playTone(audioContext, 440, 0.1, 'sine', volume);
      playTone(audioContext, 554, 0.1, 'sine', volume);
      playTone(audioContext, 659, 0.1, 'sine', volume);
      break;
    }
    case 'build': {
      // Satisfying completion chord
      playTone(audioContext, 392, 0.2, 'sine', volume); // G4
      playTone(audioContext, 523, 0.2, 'sine', volume); // C5
      playTone(audioContext, 659, 0.2, 'sine', volume); // E5
      break;
    }
    case 'done': {
      // Completion sound - descending then ascending
      playTone(audioContext, 523, 0.15, 'sine', volume);
      playTone(audioContext, 392, 0.15, 'sine', volume);
      playTone(audioContext, 523, 0.15, 'sine', volume);
      break;
    }
    case 'error': {
      // Short descending sound for errors
      playTone(audioContext, 294, 0.1, 'sine', volume);
      playTone(audioContext, 261, 0.1, 'sine', volume);
      break;
    }
    case 'success': {
      // Quick ascending sound for success
      playTone(audioContext, 330, 0.1, 'sine', volume);
      playTone(audioContext, 440, 0.1, 'sine', volume);
      break;
    }
    case 'thinking': {
      // Soft pulsing sound while thinking
      const osc = audioContext.createOscillator();
      const gain = audioContext.createGain();
      osc.type = 'sine';
      osc.frequency.value = 200;
      gain.gain.value = 0.1;
      osc.connect(gain);
      gain.connect(audioContext.destination);
      osc.start();
      gain.gain.setTargetAtTime(0.01, audioContext.currentTime, 0.01);
      osc.stop(audioContext.currentTime + 0.5);
      break;
    }
    case 'approval': {
      // Rising sound for approval needed
      playTone(audioContext, 330, 0.2, 'sine', volume);
      playTone(audioContext, 440, 0.2, 'sine', volume);
      break;
    }
    default: {
      // Subtle click
      playTone(audioContext, 880, 0.05, 'sine', volume * 0.5);
    }
  }
}

// Helper to play a chord
export function playChord(frequencies: number[], duration: number = 0.2, type: 'sine' = 'sine', volume: number = 0.3): void {
  const audioContext = getAudioContext('default');
  if (audioContext.state === 'suspended') {
    audioContext.resume();
  }
  frequencies.forEach((freq, i) => {
    setTimeout(() => {
      const oscillator = audioContext.createOscillator();
      const gainNode = audioContext.createGain();
      oscillator.type = type;
      oscillator.frequency.value = freq;
      gainNode.gain.value = volume / frequencies.length;
      oscillator.connect(gainNode);
      gainNode.connect(audioContext.destination);
      oscillator.start();
      oscillator.stop(audioContext.currentTime + duration);
    }, i * 50);
  });
}

// Cleanup on unload
export function cleanupSounds(): void {
  audioContexts.forEach((ctx) => {
    if (ctx.state !== 'running') return;
    ctx.suspend();
  });
  audioContexts.clear();
}