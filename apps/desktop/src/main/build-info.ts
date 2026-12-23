declare const __CLASSIFY_BUILD__: string | undefined

export const BUILD_COMMIT: string =
  typeof __CLASSIFY_BUILD__ === 'string' ? __CLASSIFY_BUILD__ : 'dev'
