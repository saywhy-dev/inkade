(() => {
  try {
    const rawPrefs = localStorage.getItem("inkade:preferences:v1");
    const parsed = rawPrefs ? JSON.parse(rawPrefs) : null;
    const persisted = parsed && typeof parsed === "object" && parsed.state ? parsed.state : null;
    const urlTheme = new URLSearchParams(window.location.search).get("theme");
    const pref =
      urlTheme === "light" || urlTheme === "dark" || urlTheme === "system"
        ? urlTheme
        : persisted &&
            (persisted.themePreference === "light" ||
              persisted.themePreference === "dark" ||
              persisted.themePreference === "system")
          ? persisted.themePreference
          : "system";
    const isDark =
      pref === "dark" ||
      (pref === "system" &&
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.themePreference = pref;
    if (isDark) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
    if (persisted && persisted.shellStyle) {
      document.documentElement.dataset.shell = persisted.shellStyle;
    }
    if (persisted && persisted.accentPreset) {
      document.documentElement.dataset.accent = persisted.accentPreset;
    }
    if (persisted && persisted.surfaceTheme) {
      document.documentElement.dataset.surface = persisted.surfaceTheme;
    }
  } catch {}
})();
