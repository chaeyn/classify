import { isExternalUrl } from '../../../shared/browser'
import { httpLinkFromHref } from '../../links/httpLink'
import { openLinkFromGesture, openLinkInAside } from '../../links/openLink'

export function openPdfLink(
  href: string,
  event: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>,
): void {
  if (httpLinkFromHref(href)) openLinkFromGesture(href, event)
  else if (isExternalUrl(href)) openLinkInAside(href)
}
