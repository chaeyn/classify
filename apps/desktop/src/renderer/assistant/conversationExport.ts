import { t } from '../i18n'

type ExportMessage = {
  readonly role: string
  readonly text: string
}

function heading(role: string): string {
  if (role === 'user') return t('chat.export.you')
  if (role === 'assistant') return t('chat.message.assistant')
  return t('chat.export.system')
}

export function conversationMarkdown(messages: readonly ExportMessage[]): string {
  const blocks = messages.flatMap((message) => {
    if (message.role === 'tool') return []
    const text = message.text.trim()
    if (!text) return []
    return [`## ${heading(message.role)}\n\n${text}`]
  })
  if (blocks.length === 0) return ''
  return `${blocks.join('\n\n')}\n`
}

export async function exportConversationFile(name: string, markdown: string): Promise<boolean> {
  if (typeof window === 'undefined') return false
  const documents = window.classify?.documents
  if (!documents) return false
  return documents.exportMarkdown(name, markdown)
}
