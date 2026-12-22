import type { ArtifactBytesResult, ArtifactDocTextResult } from '../../../shared/artifacts'
import type { FilePreviewTarget } from '../../../shared/file-preview'
import { storedZip } from './fixtureZip'
import { VIDEO_WEBM_BASE64 } from './fixtureVideo'

export type FixtureKind =
  'pdf' | 'text' | 'csv' | 'json' | 'office' | 'image' | 'audio' | 'video' | 'unknown'

const encoder = new TextEncoder()

function pdfText(lines: readonly string[]): string {
  const escaped = lines.map((line) => line.replace(/[\\()]/g, (char) => `\\${char}`))
  return [
    'BT /F1 22 Tf 72 720 Td',
    `(${escaped[0] ?? ''}) Tj`,
    '/F1 12 Tf',
    ...escaped.slice(1).map((line) => `0 -22 Td (${line}) Tj`),
    'ET',
  ].join('\n')
}

type PdfLink = { readonly rect: readonly number[]; readonly uri: string }

function samplePdf(
  pages: readonly (readonly string[])[],
  links: readonly (readonly PdfLink[])[] = [],
): Uint8Array {
  const objects: string[] = []
  const pageIds = pages.map((_, index) => 4 + index * 2)
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${String(id)} 0 R`).join(' ')}] /Count ${String(pages.length)} >>`
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  pages.forEach((lines, index) => {
    const pageId = pageIds[index] ?? 0
    const stream = pdfText(lines)
    const annots = (links[index] ?? []).map(
      (link) =>
        `<< /Type /Annot /Subtype /Link /Rect [${link.rect.join(' ')}] /Border [0 0 0] /A << /S /URI /URI (${link.uri}) >> >>`,
    )
    const annotEntry = annots.length > 0 ? ` /Annots [${annots.join(' ')}]` : ''
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(pageId + 1)} 0 R${annotEntry} >>`
    objects[pageId + 1] = `<< /Length ${String(stream.length)} >>\nstream\n${stream}\nendstream`
  })
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = body.length
    body += `${String(id)} 0 obj\n${objects[id] ?? ''}\nendobj\n`
  }
  const xref = body.length
  body += `xref\n0 ${String(objects.length)}\n0000000000 65535 f \n`
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`
  }
  body += `trailer\n<< /Size ${String(objects.length)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`
  return encoder.encode(body)
}

const TEXT = `import { readFile } from 'node:fs/promises'

export async function wordCount(path: string): Promise<number> {
  const text = await readFile(path, 'utf8')
  return text.split(/\\s+/).filter(Boolean).length
}

console.log(await wordCount('notes/launch-brief.md'))
`

const CSV = `region,quarter,orders,revenue
North,Q1,1204,"48,160"
North,Q2,1388,"55,520"
South,Q1,982,"39,280"
South,Q2,1101,"44,040"
"East, coast",Q1,640,"25,600"
`

const JSON_TEXT =
  '{"report":"launch","owners":["Test Person"],"steps":[{"name":"draft","done":true},{"name":"review","done":false}]}'

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture'

function sampleDocx(): Uint8Array {
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W_NS}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="1F4E79"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="1F4E79"/></w:rPr></w:style></w:styles>`
  const cell = (text: string, bold = false) =>
    `<w:tc><w:tcPr><w:tcW w:w="3600" w:type="dxa"/></w:tcPr><w:p><w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t>${text}</w:t></w:r></w:p></w:tc>`
  const row = (left: string, right: string, bold = false) =>
    `<w:tr>${cell(left, bold)}${cell(right, bold)}</w:tr>`
  const body = [
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly plan</w:t></w:r></w:p>',
    '<w:p><w:r><w:t xml:space="preserve">Owner: </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Test Person</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>Ship the file pane follow-up before the end of the quarter.</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>Keep the renderer sandbox and its content policy as they are.</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Budget</w:t></w:r></w:p>',
    `<w:tbl><w:tblPr><w:tblW w:w="7200" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:color="BFBFBF"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="3600"/><w:gridCol w:w="3600"/></w:tblGrid>${row('Item', 'Budget', true)}${row('Design', '12,000')}${row('Research', '8,500')}</w:tbl>`,
    `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="2286000" cy="1143000"/><wp:docPr id="1" name="Budget chart"/><a:graphic><a:graphicData uri="${PIC_NS}"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="chart.bmp"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2286000" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
    '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Appendix</w:t></w:r></w:p>',
    '<w:p><w:r><w:t xml:space="preserve">Project page: </w:t></w:r><w:hyperlink r:id="rIdLink"><w:r><w:t>example.com/launch</w:t></w:r></w:hyperlink></w:p>',
  ].join('')
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="${WP_NS}" xmlns:a="${A_NS}" xmlns:pic="${PIC_NS}"><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="${R_NS}/styles" Target="styles.xml"/><Relationship Id="rIdHeader" Type="${R_NS}/header" Target="header1.xml"/><Relationship Id="rIdFooter" Type="${R_NS}/footer" Target="footer1.xml"/><Relationship Id="rIdImage" Type="${R_NS}/image" Target="media/image1.bmp"/><Relationship Id="rIdLink" Type="${R_NS}/hyperlink" Target="https://example.com/launch" TargetMode="External"/></Relationships>`
  const contentTypes =
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="bmp" ContentType="image/bmp"/></Types>'
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R_NS}/officeDocument" Target="word/document.xml"/></Relationships>`
  const header = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>Quarterly plan</w:t></w:r></w:p></w:hdr>`
  const footer = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W_NS}"><w:p><w:r><w:t>Test Person · example.com</w:t></w:r></w:p></w:ftr>`
  return storedZip({
    '[Content_Types].xml': contentTypes,
    '_rels/.rels': rootRels,
    'word/document.xml': document,
    'word/_rels/document.xml.rels': rels,
    'word/styles.xml': styles,
    'word/header1.xml': header,
    'word/footer1.xml': footer,
    'word/media/image1.bmp': sampleBmp(120, 60),
  })
}

const OFFICE_TEXT = [
  'Quarterly plan',
  'Owner:\tTest Person',
  '',
  'Goals',
  'Ship the file pane follow-up before the end of the quarter.',
  'Keep the renderer sandbox and its content policy as they are.',
  '',
  'Budget',
  'Design\t12,000',
  'Research\t8,500',
].join('\n')

function sampleWav(seconds: number): Uint8Array {
  const rate = 8000
  const count = Math.floor(rate * seconds)
  const out = new Uint8Array(44 + count * 2)
  const view = new DataView(out.buffer)
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) out[offset + i] = text.charCodeAt(i)
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + count * 2, true)
  ascii(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, count * 2, true)
  for (let i = 0; i < count; i += 1) {
    view.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 6000), true)
  }
  return out
}

function sampleBmp(width: number, height: number): Uint8Array {
  const row = width * 3 + ((4 - ((width * 3) % 4)) % 4)
  const size = 54 + row * height
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  out[0] = 0x42
  out[1] = 0x4d
  view.setUint32(2, size, true)
  view.setUint32(10, 54, true)
  view.setUint32(14, 40, true)
  view.setInt32(18, width, true)
  view.setInt32(22, height, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, 24, true)
  view.setUint32(34, row * height, true)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = 54 + y * row + x * 3
      out[at] = 160 + Math.round((y / height) * 80)
      out[at + 1] = 110 + Math.round((x / width) * 80)
      out[at + 2] = 60 + Math.round(((x + y) / (width + height)) * 60)
    }
  }
  return out
}

function base64Bytes(text: string): Uint8Array {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

const FIXTURES: Record<FixtureKind, { target: FilePreviewTarget; bytes: () => Uint8Array }> = {
  pdf: {
    target: {
      mediaId: 'a1'.repeat(32),
      name: 'launch-brief.pdf',
      mimeType: 'application/pdf',
      size: 0,
    },
    bytes: () =>
      samplePdf(
        [
          [
            'Launch brief',
            'The launch moves to the second week of the quarter.',
            'Owners: Test Person, Research bot.',
            'Search for the word budget to see matches on both pages.',
            'The budget stays inside the plan agreed last month.',
          ],
          [
            'Appendix',
            'Budget lines are listed in the shared table.',
            'Contact: test@example.com',
            'Project page: https://example.com/launch',
          ],
        ],
        [[], [{ rect: [72, 650, 320, 668], uri: 'https://example.com/launch' }]],
      ),
  },
  text: {
    target: {
      mediaId: 'b2'.repeat(32),
      name: 'word-count.ts',
      mimeType: 'text/plain',
      size: TEXT.length,
    },
    bytes: () => encoder.encode(TEXT),
  },
  csv: {
    target: {
      mediaId: 'd4'.repeat(32),
      name: 'orders.csv',
      mimeType: 'text/csv',
      size: CSV.length,
    },
    bytes: () => encoder.encode(CSV),
  },
  json: {
    target: {
      mediaId: 'e5'.repeat(32),
      name: 'launch.json',
      mimeType: 'application/json',
      size: JSON_TEXT.length,
    },
    bytes: () => encoder.encode(JSON_TEXT),
  },
  office: {
    target: {
      mediaId: 'f6'.repeat(32),
      name: 'quarterly-plan.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 48_213,
    },
    bytes: sampleDocx,
  },
  image: {
    target: {
      mediaId: '17'.repeat(32),
      name: 'chart.bmp',
      mimeType: 'image/bmp',
      size: 0,
    },
    bytes: () => sampleBmp(320, 200),
  },
  audio: {
    target: {
      mediaId: '28'.repeat(32),
      name: 'standup-note.wav',
      mimeType: 'audio/wav',
      size: 0,
    },
    bytes: () => sampleWav(2),
  },
  video: {
    target: {
      mediaId: '39'.repeat(32),
      name: 'screen-capture.webm',
      mimeType: 'video/webm',
      size: 0,
    },
    bytes: () => base64Bytes(VIDEO_WEBM_BASE64),
  },
  unknown: {
    target: {
      mediaId: 'c3'.repeat(32),
      name: 'site-backup.zip',
      mimeType: 'application/zip',
      size: 18_874_368,
    },
    bytes: () => new Uint8Array(0),
  },
}

export function fixtureTarget(kind: FixtureKind): FilePreviewTarget {
  const fixture = FIXTURES[kind]
  return fixture.target.size === 0
    ? { ...fixture.target, size: fixture.bytes().byteLength }
    : fixture.target
}

export function fixtureDocText(mediaId: string): ArtifactDocTextResult {
  return mediaId === FIXTURES.office.target.mediaId
    ? { ok: true, text: OFFICE_TEXT }
    : { ok: false, error: 'This file is not in the media store.' }
}

export function fixtureBytes(mediaId: string): ArtifactBytesResult {
  const fixture = Object.values(FIXTURES).find((entry) => entry.target.mediaId === mediaId)
  if (!fixture) return { ok: false, error: 'This file is not in the media store.' }
  return { ok: true, bytes: fixture.bytes() }
}
