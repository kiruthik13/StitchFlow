module.exports = {
  Platform: { OS: 'android', Version: 34, select: (obj) => obj.android ?? obj.default ?? obj.ios },
  NativeModules: {},
  AppState: { addEventListener: () => ({ remove: () => {} }) },
};
