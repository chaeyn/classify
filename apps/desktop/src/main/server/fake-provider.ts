import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

type FakeProviderOptions = {
  registration?: boolean
  registrationStatus?: number
  metadataDocument?: boolean
  scopes?: readonly string[]
  email?: string
}

export class FakeOAuthProvider {
  readonly origin: string
  readonly counts = { authorize: 0, register: 0, token: 0 }
  readonly clients: string[] = []
  approve = true
  readonly #close: () => Promise<void>

  private constructor(origin: string, close: () => Promise<void>) {
    this.origin = origin
    this.#close = close
  }

  static start(options: FakeProviderOptions = {}): Promise<FakeOAuthProvider> {
    const holder: { provider: FakeOAuthProvider | null } = { provider: null }
    const server = createServer((request, response) => {
      const provider = holder.provider
      if (!provider) return response.writeHead(503).end()
      void provider.#route(request, response, options).catch(() => {
        if (!response.headersSent) response.writeHead(500).end()
      })
    })
    return new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (address === null || typeof address === 'string') return reject(new Error('no port'))
        const provider = new FakeOAuthProvider(
          `http://127.0.0.1:${String(address.port)}`,
          () =>
            new Promise((done) => {
              server.close(() => done())
              server.closeAllConnections()
            }),
        )
        holder.provider = provider
        resolve(provider)
      })
    })
  }

  async browser(authorizeUrl: string): Promise<boolean> {
    const authorize = new URL(authorizeUrl)
    this.counts.authorize += 1
    this.clients.push(authorize.searchParams.get('client_id') ?? '')
    if (!this.approve) return true
    const redirect = authorize.searchParams.get('redirect_uri')
    if (redirect === null) throw new Error('missing redirect')
    const callback = new URL(redirect)
    callback.searchParams.set('code', 'browser-code')
    callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
    callback.searchParams.set('iss', this.origin)
    await fetch(callback)
    return true
  }

  close(): Promise<void> {
    return this.#close()
  }

  async #route(
    request: IncomingMessage,
    response: ServerResponse,
    options: FakeProviderOptions,
  ): Promise<void> {
    const origin = this.origin
    const url = new URL(request.url ?? '/', origin)
    const scopes = options.scopes ?? ['read', 'write']
    if (request.method === 'GET' && url.pathname.includes('oauth-protected-resource')) {
      return send(response, 200, {
        resource: origin,
        authorization_servers: [origin],
        scopes_supported: scopes,
        bearer_methods_supported: ['header'],
      })
    }
    if (request.method === 'GET' && url.pathname.includes('oauth-authorization-server')) {
      return send(response, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        authorization_response_iss_parameter_supported: true,
        ...(options.registration ? { registration_endpoint: `${origin}/register` } : {}),
        ...(options.metadataDocument ? { client_id_metadata_document_supported: true } : {}),
      })
    }
    if (request.method === 'POST' && url.pathname === '/register') {
      this.counts.register += 1
      const body = JSON.parse(await readBody(request)) as { redirect_uris?: string[] }
      if (options.registrationStatus !== undefined) {
        return send(response, options.registrationStatus, { error: 'forbidden' })
      }
      return send(response, 201, {
        client_id: 'issued-client',
        redirect_uris: body.redirect_uris ?? [],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      })
    }
    if (request.method === 'POST' && url.pathname === '/token') {
      this.counts.token += 1
      await readBody(request)
      return send(response, 200, {
        access_token: 'access-1',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'refresh-1',
        scope: scopes.join(' '),
        ...(options.email === undefined ? {} : { email: options.email }),
      })
    }
    send(response, 404, { error: 'not_found' })
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}
