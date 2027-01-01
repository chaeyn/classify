const fs = require('node:fs');
const path = require('node:path');
const { withInfoPlist, withXcodeProject } = require('@expo/config-plugins');

const TARGET_NAME = 'ClassifyLiveActivityExtension';
const SWIFT_FILES = ['ClassifyLiveActivityWidget.swift', 'ClassifyLiveActivityAttributes.swift'];

function copyExtensionFiles(projectRoot, platformProjectRoot) {
  const source = path.join(projectRoot, 'modules', 'classify-live-activity');
  const target = path.join(platformProjectRoot, TARGET_NAME);
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(
    path.join(source, 'widget', 'ClassifyLiveActivityWidget.swift'),
    path.join(target, 'ClassifyLiveActivityWidget.swift')
  );
  fs.copyFileSync(
    path.join(source, 'ios', 'ClassifyLiveActivityAttributes.swift'),
    path.join(target, 'ClassifyLiveActivityAttributes.swift')
  );
  fs.copyFileSync(
    path.join(source, 'widget', 'Info.plist'),
    path.join(target, `${TARGET_NAME}-Info.plist`)
  );
}

function applyBuildSettings(project, target, config) {
  const configListSection = project.pbxXCConfigurationList();
  const buildConfigSection = project.pbxXCBuildConfigurationSection();
  const listId = target.pbxNativeTarget.buildConfigurationList;
  const list = configListSection[listId];
  const bundleId = config.ios?.bundleIdentifier ?? 'com.chaeyn.classify';
  const marketingVersion = config.ios?.version ?? config.version ?? '0.1.0';
  const currentProjectVersion = config.ios?.buildNumber ?? '1';
  const settings = {
    PRODUCT_BUNDLE_IDENTIFIER: `"${bundleId}.liveactivity"`,
    INFOPLIST_FILE: `${TARGET_NAME}/${TARGET_NAME}-Info.plist`,
    GENERATE_INFOPLIST_FILE: 'NO',
    SWIFT_VERSION: '5.9',
    IPHONEOS_DEPLOYMENT_TARGET: '16.2',
    TARGETED_DEVICE_FAMILY: '"1,2"',
    APPLICATION_EXTENSION_API_ONLY: 'YES',
    CURRENT_PROJECT_VERSION: currentProjectVersion,
    MARKETING_VERSION: marketingVersion,
    SKIP_INSTALL: 'YES',
    SWIFT_EMIT_LOC_STRINGS: 'YES',
    CODE_SIGN_STYLE: 'Automatic',
  };
  if (config.ios?.appleTeamId) settings.DEVELOPMENT_TEAM = config.ios.appleTeamId;
  for (const item of list?.buildConfigurations ?? []) {
    const configuration = buildConfigSection[item.value];
    if (configuration?.buildSettings) Object.assign(configuration.buildSettings, settings);
  }
}

function ensureTargetDependency(project, target) {
  const objects = project.hash.project.objects;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const mainTarget = project.getFirstTarget();
  const main = project.pbxNativeTargetSection()[mainTarget.uuid];
  if (!main) throw new Error('Could not find the main iOS target');
  main.dependencies ??= [];
  const dependencies = objects.PBXTargetDependency;
  const existing = main.dependencies.some((item) => dependencies[item.value]?.target === target.uuid);
  if (!existing) project.addTargetDependency(mainTarget.uuid, [target.uuid]);
}

module.exports = function withLiveActivity(config) {
  config = withInfoPlist(config, (config) => {
    config.modResults.NSSupportsLiveActivities = true;
    return config;
  });
  config = withXcodeProject(config, (config) => {
    const project = config.modResults;
    const projectRoot = config.modRequest.projectRoot;
    const platformProjectRoot = config.modRequest.platformProjectRoot;
    copyExtensionFiles(projectRoot, platformProjectRoot);
    if (project.findTargetKey(TARGET_NAME)) return config;
    const bundleId = config.ios?.bundleIdentifier ?? 'com.chaeyn.classify';
    const target = project.addTarget(TARGET_NAME, 'app_extension', TARGET_NAME, `${bundleId}.liveactivity`);
    ensureTargetDependency(project, target);
    project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', target.uuid, 'app_extension', '""');
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid, 'app_extension', '""');
    const groupKey = project.pbxCreateGroup(TARGET_NAME, TARGET_NAME);
    const mainGroup = project.getFirstProject().firstProject.mainGroup;
    project.addToPbxGroup(groupKey, mainGroup);
    project.addFile(`${TARGET_NAME}-Info.plist`, groupKey);
    for (const file of SWIFT_FILES) {
      project.addSourceFile(file, { target: target.uuid }, groupKey);
    }
    applyBuildSettings(project, target, config);
    return config;
  });
  return config;
};
