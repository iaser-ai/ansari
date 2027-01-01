const path = require('node:path');
const config = require('../metro.config.js');
const inner = config.resolver.resolveRequest;
const SHIM = { 'expo-video': 'shim-video.tsx', 'react-native-reanimated': 'shim-reanimated.tsx' };
config.resolver.resolveRequest = (context, name, platform) => {
  const own = /^@\/components\/(AmbientVideo|AmbientLayer)$/.exec(name);
  if (own) return { type: 'sourceFile', filePath: path.join(__dirname, process.env.REV, 'components', own[1] + '.tsx') };
  if (process.env.SHIM === '1' && SHIM[name] && /shots\.tmp[\\/](before|after)[\\/]components[\\/]/.test(context.originModulePath))
    return { type: 'sourceFile', filePath: path.join(__dirname, SHIM[name]) };
  return inner(context, name, platform);
};
module.exports = config;
