const { getDefaultConfig } = require("expo/metro-config");

// Uniwind is installed but NOT wired into Metro. Its Metro wrapper
// (`withUniwindConfig` from "uniwind/metro") redirects every `react-native`
// import to its own re-export shim, and that shim (checked through uniwind
// 1.14.0, the latest on 2026-11-24) does not forward React Native 0.88's new
// exports such as `AssetRegistry`. expo-asset 58 imports `AssetRegistry` from
// "react-native", so with the wrapper every @expo/vector-icons font fails to
// load on native (#428). Nothing in the app uses Uniwind (the UI is
// StyleSheet-only); `gen:types` still generates its types. Re-wiring it is
// #264's call, once upstream forwards the new exports.
const config = getDefaultConfig(__dirname);

// Session replay, the feedback widget and performance measurement are off
// (#468), but the Sentry SDK's index imports them and Metro does not drop
// unused code. On the web the first two are left out, with the `web-vitals`
// package that the third reads: about a fifth of the SDK's file. The SDK's own
// two `feedback*` files go with them: they call the widget as they load, which
// would stop the whole SDK. scripts/check-sentry-web.mjs shows that it still loads, and holds
// its size. (Not part of the native fingerprint.)
const UNUSED_ON_WEB =
  /[\\/]web-vitals[\\/]dist[\\/]|[\\/]@sentry[\\/](?:feedback[\\/]|replay(?:-canvas)?[\\/]|browser[\\/].*[\\/]feedback(?:Async|Sync)\.js$)/;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const found = context.resolveRequest(context, moduleName, platform);
  return platform === "web" && UNUSED_ON_WEB.test(found.filePath ?? "") ? { type: "empty" } : found;
};

module.exports = config;
