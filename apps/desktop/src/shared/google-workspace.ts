import { GOOGLE_MCP_CONNECTORS, placeholderProduct } from '@chaeyn/classify-protocol'

const GOOGLE_WORKSPACE_MCP =
  /^https:\/\/(?:gmailmcp|calendarmcp|drivemcp|docsmcp|sheetsmcp|slidesmcp|chatmcp|tasksmcp|people)\.googleapis\.com\/mcp\/v1(?:self)?\/?$/

const RETIRED_GATEWAY = /^https:\/\/google\.maru\.chaeyn\.com\/mcp\/(?:gmail|calendar|drive)\/?$/

export {
  GOOGLE_GATEWAY_CONNECTORS,
  GOOGLE_MCP_CONNECTORS,
  gatewayResource,
  googleMcpEnabled,
  parseGatewayUrl,
  placeholderProduct,
} from '@chaeyn/classify-protocol'

export const GATEWAY_INVALID =
  "Enter the gateway's https address, such as https://gateway.example.com."
export const GATEWAY_NEEDED = 'Connect it from Connect apps with a gateway URL first.'

export const GOOGLE_PERSONAL_CLIENT_URL =
  'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true'

export function isGoogleWorkspaceUrl(url: string): boolean {
  return GOOGLE_WORKSPACE_MCP.test(url)
}

const NEW_GOOGLE_MCP_CONNECTORS: ReadonlySet<string> = new Set([
  'docs-mcp',
  'sheets-mcp',
  'slides-mcp',
])

export function isGoogleMcpConnector(id: string): boolean {
  return GOOGLE_MCP_CONNECTORS.has(id) || NEW_GOOGLE_MCP_CONNECTORS.has(id)
}

export function isGoogleAccountUrl(url: string): boolean {
  return (
    GOOGLE_WORKSPACE_MCP.test(url) || RETIRED_GATEWAY.test(url) || placeholderProduct(url) !== null
  )
}
