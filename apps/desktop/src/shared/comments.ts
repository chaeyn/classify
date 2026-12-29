export const MESSAGE_COMMENTS_FEATURE = 'message-comments'
export const MESSAGE_COMMENTS_MAX = 20
export const COMMENT_QUOTE_MAX = 1000
export const COMMENT_TEXT_MAX = 1000

export type CommentInput = {
  source: string
  quote: string
  comment?: string
  occurrence?: number
}
