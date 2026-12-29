import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { awayClock } from '../assistant/away'
import { resolveEnvironment } from '../assistant/environment'
import { appearanceStore } from '../assistant/settings'
import { languageStore } from '../i18n'
import { voiceLanguageStore } from '../voice/voiceLanguage'
import { preloadGhosttyModule } from '../runs/terminal/ghosttyModule'
import { App } from './App'
import './styles.css'

void import('../assistant/ui-motion.css')
void import('../assistant/model-picker.css')
void import('../assistant/work-trace.css')
void import('../assistant/comments.css')

preloadGhosttyModule()

awayClock()
appearanceStore.start()
languageStore.start()
voiceLanguageStore.start()

const root = document.getElementById('root')
if (!root) throw new Error('missing #root element')

void resolveEnvironment().then((environment) => {
  createRoot(root).render(
    <StrictMode>
      <App environment={environment} />
    </StrictMode>,
  )
  performance.mark('classify:app-render')
})
