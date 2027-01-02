import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import type { Message, VoiceCallRecapTeam } from '../../../shared/assistant'
import { usePortalContainer } from '../../assistant/context'
import { Icon } from '../../assistant/icons'
import { formatDateTime, useT } from '../../i18n'
import { formatCallElapsed } from './callView'
import './CallRecap.css'

export function VoiceCallRecapCard({
  message,
  team,
}: {
  message: Message
  team?: VoiceCallRecapTeam
}) {
  const t = useT()
  const container = usePortalContainer()
  const [open, setOpen] = useState(false)
  const recap = message.voiceCall
  if (!recap) return null
  const duration = formatCallElapsed(recap.durationMs)
  return (
    <article
      className="voice-recap"
      data-message-id={message.id}
      aria-label={t('voice.call.recap.label')}
    >
      <div className="voice-recap-head">
        <span className="voice-recap-icon" aria-hidden="true">
          <Icon name="phone" size={16} />
        </span>
        <p className="voice-recap-title">{t('voice.call.recap.title', { duration })}</p>
      </div>
      {team !== undefined && (
        <p className="voice-recap-team">
          {t('voice.call.teamContext', { name: team.leader, team: team.team })}
        </p>
      )}
      <button
        type="button"
        className="text-button voice-recap-transcript"
        onClick={() => setOpen(true)}
      >
        {t('voice.call.recap.viewTranscript')}
      </button>
      {open && (
        <Dialog.Root
          open
          onOpenChange={(next) => {
            if (!next) setOpen(false)
          }}
        >
          <Dialog.Portal container={container}>
            <Dialog.Overlay className="scrim" data-align="center">
              <Dialog.Content className="voice-transcript" aria-describedby={undefined}>
                <Dialog.Title className="voice-transcript-title">
                  {t('voice.call.transcript.title')}
                </Dialog.Title>
                <div className="voice-transcript-body">
                  {recap.transcript.length === 0 ? (
                    <p className="voice-transcript-empty">{t('voice.call.transcript.empty')}</p>
                  ) : (
                    <ol className="voice-transcript-list">
                      {recap.transcript.map((turn, index) => (
                        <li key={index} className="voice-transcript-turn" data-role={turn.role}>
                          <div className="voice-transcript-meta">
                            <span className="voice-transcript-speaker">
                              {turn.role === 'user'
                                ? t('voice.call.transcript.user')
                                : (team?.leader ?? t('voice.call.transcript.assistant'))}
                            </span>
                            {turn.at !== undefined && (
                              <time
                                className="voice-transcript-time"
                                dateTime={new Date(turn.at).toISOString()}
                              >
                                {formatDateTime(turn.at, {
                                  hour: 'numeric',
                                  minute: '2-digit',
                                })}
                              </time>
                            )}
                          </div>
                          <p className="voice-transcript-text">{turn.text}</p>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
                <div className="voice-transcript-actions">
                  <Dialog.Close asChild>
                    <button type="button" className="text-button">
                      {t('common.close')}
                    </button>
                  </Dialog.Close>
                </div>
              </Dialog.Content>
            </Dialog.Overlay>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </article>
  )
}
