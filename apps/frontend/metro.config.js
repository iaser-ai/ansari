const { unstableBeforeAssetSerializationDebugIdPlugin } = require("@sentry/react-native/metro");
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
//
// iOS and Android bundles carry the code that puts their debug id on an error
// report, so that Sentry finds their source map (#534). The web export gets
// its own from scripts/web-source-maps.mjs and is left as it is.
const debugIdOnPhones = (options) =>
  ["ios", "android"].includes(options.graph.transformOptions.platform)
    ? unstableBeforeAssetSerializationDebugIdPlugin(options)
    : options.premodules;
const config = getDefaultConfig(__dirname, { unstable_beforeAssetSerializationPlugins: [debugIdOnPhones] });

// Session replay, the feedback widget and performance measurement are off
// (#468, #534), but the Sentry SDK's index imports them and Metro does not drop
// unused code. The first two are left out of every bundle, with the
// `web-vitals` package that the web's third reads: about a fifth of the SDK's
// file there. The SDK's own two `feedback*` files go with them: they call the
// widget as they load, which would stop the whole SDK.
// scripts/check-sentry-web.mjs shows that it still loads on the web, and holds
// its size. (Not part of the native fingerprint.)
const UNUSED =
  /[\\/]web-vitals[\\/]dist[\\/]|[\\/]@sentry[\\/](?:feedback[\\/]|replay(?:-canvas)?[\\/]|browser[\\/].*[\\/]feedback(?:Async|Sync)\.js$)/;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const found = context.resolveRequest(context, moduleName, platform);
  return UNUSED.test(found.filePath ?? "") ? { type: "empty" } : found;
};

module.exports = config;
