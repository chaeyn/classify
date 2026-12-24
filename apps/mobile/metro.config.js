const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const upstream = config.resolver.resolveRequest;

config.watchFolders = [
  ...(config.watchFolders ?? []),
  path.resolve(__dirname, '../../packages/protocol/src'),
  path.resolve(__dirname, '../../packages/visualize/src'),
];
config.resolver.nodeModulesPaths = [
  ...(config.resolver.nodeModulesPaths ?? []),
  path.resolve(__dirname, 'node_modules'),
];

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = upstream ?? context.resolveRequest;
  if (moduleName.startsWith('.') && moduleName.endsWith('.js')) {
    try {
      return resolve(context, moduleName.slice(0, -3) + '.ts', platform);
    } catch {
      return resolve(context, moduleName, platform);
    }
  }
  return resolve(context, moduleName, platform);
};

module.exports = config;
