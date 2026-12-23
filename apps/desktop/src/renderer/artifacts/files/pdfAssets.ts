import PDF_DATA from 'virtual:pdfjs-data'

function decodeBase64(payload: string): Uint8Array {
  const binary = atob(payload)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export class BundledPdfData {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const load = Object.hasOwn(PDF_DATA, kind) ? PDF_DATA[kind]?.[filename] : undefined
    if (!load || !Object.hasOwn(PDF_DATA[kind] ?? {}, filename)) {
      throw new Error(`Missing PDF data: ${filename}`)
    }
    return decodeBase64(await load())
  }
}

export const PDF_DATA_BASES = {
  cMapUrl: 'classify-pdf/cmaps/',
  standardFontDataUrl: 'classify-pdf/fonts/',
  wasmUrl: 'classify-pdf/wasm/',
} as const
