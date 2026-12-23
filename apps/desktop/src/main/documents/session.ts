import type { UploadSource } from '../../shared/media-upload'
import type { ClassifyServerService } from '../server/service'
import type { ServerMediaUpload } from '../server/media'
import { createDocumentsSync, type DocumentsSync } from './sync'

type AttachDocumentsDeps = {
  root: string
  server: ClassifyServerService
  upload: (source: UploadSource) => Promise<ServerMediaUpload>
}

export function attachDocuments(deps: AttachDocumentsDeps): DocumentsSync {
  const sync = createDocumentsSync({
    root: deps.root,
    call: (method, params) => deps.server.call(method, params),
    upload: async (file) => {
      const result = await deps.upload({ kind: 'bytes', ...file })
      if (!result.ok) throw new Error(result.error)
    },
  })
  const follow = (): void => {
    const status = deps.server.view().status
    if (status.kind === 'connected') sync.online(deps.server.hello()?.dataId)
    else sync.offline()
  }
  deps.server.onView(follow)
  deps.server.onEvent((frame) => sync.event(frame))
  follow()
  return sync
}
