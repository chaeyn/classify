import type { ElicitationsApi } from '../../shared/elicitations'

let override: ElicitationsApi | null = null

export function setFakeElicitations(api: ElicitationsApi): void {
  override = api
}

export function elicitationsSource(): ElicitationsApi | undefined {
  return (
    override ?? (window as { classify?: { elicitations?: ElicitationsApi } }).classify?.elicitations
  )
}
