import type { ConfigContext, ExpoConfig } from 'expo/config';

const suffix = process.env.APP_VARIANT === 'development' ? '.dev' : '';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  ios: { ...config.ios, bundleIdentifier: `${config.ios?.bundleIdentifier}${suffix}` },
  android: { ...config.android, package: `${config.android?.package}${suffix}` },
  plugins: [...(config.plugins ?? []), './plugins/with-ios-app-delegate-fix'],
});
