import type { ClassifyBridge } from '../../shared/bridge'

declare global {
  interface Window {
    readonly classify: ClassifyBridge
  }
}
