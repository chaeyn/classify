import { createContext, useContext } from 'react'
import type { ChoiceCard, ChoiceOption, Message } from '../../shared/assistant'

export type ChoiceCardPicks = {
  pendingOptionKey(messageId: string): string | null
  sentOptionKey(messageId: string): string | null
  pick(message: Message, card: ChoiceCard, option: ChoiceOption): boolean
  undo(messageId: string): boolean
}

export const ChoiceCardPicksContext = createContext<ChoiceCardPicks | null>(null)

export function useChoiceCardPicks(): ChoiceCardPicks {
  const picks = useContext(ChoiceCardPicksContext)
  if (!picks) throw new Error('ChoiceCard needs a ChoiceCardPicksProvider')
  return picks
}
