// For check-sentry-phone.mjs only (#534). It is put into a throwaway copy of
// the app, never into the app: adds the deliberate native crashes to the
// generated projects, and calls them where the app starts.
/* global __dirname */
const { copyFileSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const { IOSConfig, withAppDelegate, withDangerousMod, withMainApplication, withXcodeProject } = require('expo/config-plugins');

function after(source, line, more) {
  const parts = source.split(`${line}\n`);
  if (parts.length !== 2) throw new Error(`planted: "${line}" is there ${parts.length - 1} times, not once.`);
  return parts.join(`${line}\n${more}\n`);
}

module.exports = (config) => {
  config = withDangerousMod(config, ['ios', (mod) => {
    for (const file of ['Planted.swift', 'Planted.mm']) {
      copyFileSync(join(__dirname, file), join(mod.modRequest.platformProjectRoot, mod.modRequest.projectName, file));
    }
    return mod;
  }]);
  config = withXcodeProject(config, (mod) => {
    const group = mod.modRequest.projectName;
    for (const file of ['Planted.swift', 'Planted.mm']) {
      mod.modResults = IOSConfig.XcodeUtils.addBuildSourceFileToGroup({ filepath: `${group}/${file}`, groupName: group, project: mod.modResults });
    }
    return mod;
  });
  config = withAppDelegate(config, (mod) => {
    mod.modResults.contents = after(mod.modResults.contents, '    let delegate = ReactNativeDelegate()', '    Planted.run()');
    return mod;
  });
  config = withDangerousMod(config, ['android', (mod) => {
    const source = readFileSync(join(__dirname, 'Planted.kt'), 'utf8');
    writeFileSync(join(mod.modRequest.platformProjectRoot, 'app/src/main/java/chat/ansari/app/Planted.kt'), source);
    return mod;
  }]);
  return withMainApplication(config, (mod) => {
    mod.modResults.contents = after(mod.modResults.contents, '    super.onCreate()', '    Planted.run(this)');
    return mod;
  });
};
