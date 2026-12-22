const NAMES: Readonly<Record<string, string>> = {
  'cohere-nano': 'Cohere Transcribe Nano',
  'canora-korean': 'Canora Korean',
  'gpu-tts': 'GPU voice pack',
  supertonic: 'Supertonic 3',
}

const BUILTIN = new Set(Object.keys(NAMES))

export function engineName(engine: string): string {
  return NAMES[engine] ?? engine
}

export function builtinEngine(engine: string): boolean {
  return BUILTIN.has(engine)
}
