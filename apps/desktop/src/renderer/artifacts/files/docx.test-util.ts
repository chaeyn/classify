import { storedZip } from './fixtureZip'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'

const DEFAULT_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style></w:styles>`

export type DocxParts = {
  readonly body: string
  readonly styles?: string
  readonly header?: string
  readonly footer?: string
  readonly rels?: string
  readonly media?: Readonly<Record<string, string | Uint8Array>>
  readonly extraParts?: Readonly<Record<string, string | Uint8Array>>
}

export function buildDocx(parts: DocxParts): Uint8Array {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="bmp" ContentType="image/bmp"/><Default Extension="jpeg" ContentType="image/jpeg"/></Types>`
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
  const refs = [
    parts.header ? `<w:headerReference w:type="default" r:id="rIdHeader"/>` : '',
    parts.footer ? `<w:footerReference w:type="default" r:id="rIdFooter"/>` : '',
  ].join('')
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"><w:body>${parts.body}<w:sectPr>${refs}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`
  const rels = [
    `<Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/>`,
    parts.header ? `<Relationship Id="rIdHeader" Type="${R}/header" Target="header1.xml"/>` : '',
    parts.footer ? `<Relationship Id="rIdFooter" Type="${R}/footer" Target="footer1.xml"/>` : '',
    parts.rels ?? '',
  ].join('')
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`
  const entries: Record<string, string | Uint8Array> = {
    '[Content_Types].xml': contentTypes,
    '_rels/.rels': rootRels,
    'word/document.xml': document,
    'word/_rels/document.xml.rels': documentRels,
    'word/styles.xml': parts.styles ?? DEFAULT_STYLES,
  }
  Object.assign(entries, parts.extraParts)
  if (parts.header) {
    entries['word/header1.xml'] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="${W}">${parts.header}</w:hdr>`
  }
  if (parts.footer) {
    entries['word/footer1.xml'] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W}">${parts.footer}</w:ftr>`
  }
  for (const [name, value] of Object.entries(parts.media ?? {})) {
    entries[`word/media/${name}`] = value
  }
  return storedZip(entries)
}

export function paragraph(text: string, style?: string): string {
  const styleTag = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''
  return `<w:p>${styleTag}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
}

export function imageRun(relId: string): string {
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="914400" cy="457200"/><wp:docPr id="1" name="Picture 1"/><a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="chart.bmp"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
}

export function hyperlinkRun(relId: string, text: string): string {
  return `<w:hyperlink r:id="${relId}"><w:r><w:t>${text}</w:t></w:r></w:hyperlink>`
}

export function anchorRun(anchor: string, text: string): string {
  return `<w:hyperlink w:anchor="${anchor}"><w:r><w:t>${text}</w:t></w:r></w:hyperlink>`
}

export function externalLinkRel(id: string, target: string): string {
  return `<Relationship Id="${id}" Type="${R}/hyperlink" Target="${target}" TargetMode="External"/>`
}
