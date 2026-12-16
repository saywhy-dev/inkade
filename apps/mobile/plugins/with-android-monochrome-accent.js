const { AndroidConfig, withAndroidStyles } = require("expo/config-plugins");

const MONOCHROME_ACCENT_HEX = "#171717";
const ACCENT_STYLE_KEYS = [
  "colorAccent",
  "colorControlActivated",
  "android:colorAccent",
  "android:colorControlActivated",
];

function applyMonochromeAccentStyles(stylesXml) {
  const parent = AndroidConfig.Styles.getAppThemeGroup();
  let next = stylesXml;
  for (const name of ACCENT_STYLE_KEYS) {
    next = AndroidConfig.Styles.assignStylesValue(next, {
      add: true,
      parent,
      name,
      value: MONOCHROME_ACCENT_HEX,
    });
  }
  return next;
}

/**
 * Persists Inkade's monochrome ink accent (`#171717`) for Android AppTheme controls
 * (`colorAccent` and `colorControlActivated`) across future `expo prebuild --clean` runs.
 */
function withAndroidMonochromeAccent(config) {
  return withAndroidStyles(config, (mod) => {
    mod.modResults = applyMonochromeAccentStyles(mod.modResults);
    return mod;
  });
}

module.exports = withAndroidMonochromeAccent;
module.exports.applyMonochromeAccentStyles = applyMonochromeAccentStyles;
module.exports.MONOCHROME_ACCENT_HEX = MONOCHROME_ACCENT_HEX;
module.exports.ACCENT_STYLE_KEYS = ACCENT_STYLE_KEYS;
