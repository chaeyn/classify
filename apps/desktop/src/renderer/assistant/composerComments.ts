import type { CommentRef } from '../../shared/assistant'

const lists = new Map<string, CommentRef[]>()

export const composerComments = {
  get(key: string): CommentRef[] {
    return lists.get(key) ?? []
  },
  set(key: string, comments: CommentRef[]): void {
    if (comments.length) lists.set(key, comments)
    else lists.delete(key)
  },
  reset(): void {
    lists.clear()
  },
}
