const CACHED_THEME_PROPS_KEY = "smpp-cached-theme-props";

function applyCachedTheme() {
  const root = document.documentElement;
  if (!root) return;

  let raw: string | null = null;
  try {
    raw = localStorage.getItem(CACHED_THEME_PROPS_KEY);
  } catch {
    return;
  }

  if (!raw) return;

  try {
    const props = JSON.parse(raw) as unknown;
    if (!props || typeof props !== "object" || Array.isArray(props)) return;

    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith("--") && typeof value === "string") {
        root.style.setProperty(key, value);
      }
    }
  } catch {
    // Ignore malformed cached theme data
  }
}

applyCachedTheme();
