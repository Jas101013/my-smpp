import {
  isSupportedThemeColorProperty,
  validateThemeFile,
} from "./theme-file.js";
import type { Theme } from "../main-features/appearance/themes.js";

export const MAX_THEME_SETTINGS_FILE_SIZE = 20 * 1024 * 1024;

export type ThemeSettingsBundle = {
  format: "education-portal-theme-settings";
  version: 1;
  themes: Array<{
    id: string;
    displayName: string;
    cssProperties: Record<string, string>;
  }>;
  settings: {
    activeThemeId: string | null;
    accentColor: string | null;
    contrastColor: "auto" | "black" | "white";
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateThemeSettingsBundle(
  value: unknown,
  fallbackTheme: Theme
): ThemeSettingsBundle {
  if (
    !isRecord(value) ||
    value["format"] !== "education-portal-theme-settings" ||
    value["version"] !== 1 ||
    !Array.isArray(value["themes"]) ||
    !isRecord(value["settings"])
  ) {
    throw new Error(
      "Dit thema- en instellingenbestand wordt niet ondersteund."
    );
  }

  if (value["themes"].length > 500) {
    throw new Error("Het bestand bevat te veel thema's.");
  }

  const seenIds = new Set<string>();
  const themes = value["themes"].map((item) => {
    if (
      !isRecord(item) ||
      typeof item["id"] !== "string" ||
      !item["id"].trim() ||
      item["id"].length > 200 ||
      typeof item["displayName"] !== "string" ||
      !item["displayName"].trim() ||
      item["displayName"].length > 200 ||
      !isRecord(item["cssProperties"])
    ) {
      throw new Error("Een thema bevat een ongeldige naam, ID of kleur.");
    }

    const id = item["id"].trim();
    if (seenIds.has(id)) {
      throw new Error("Het bestand bevat dubbele thema-ID's.");
    }
    seenIds.add(id);

    const cssProperties: Record<string, string> = {
      ...fallbackTheme.cssProperties,
    };
    for (const [key, color] of Object.entries(item["cssProperties"])) {
      if (!isSupportedThemeColorProperty(key)) continue;
      if (typeof color !== "string") {
        throw new Error("Een thema bevat een ongeldige kleurwaarde.");
      }
      cssProperties[key] = color;
    }

    const validated = validateThemeFile({
      format: "smpp-theme",
      version: 1,
      theme: {
        displayName: item["displayName"],
        cssProperties,
      },
      background: null,
    });

    return {
      id,
      displayName: validated.theme.displayName,
      cssProperties: validated.theme.cssProperties,
    };
  });

  const settings = value["settings"];
  const activeThemeId = settings["activeThemeId"];
  const accentColor = settings["accentColor"];
  const contrastColor = settings["contrastColor"];

  if (
    activeThemeId !== null &&
    (typeof activeThemeId !== "string" ||
      !activeThemeId.trim() ||
      activeThemeId.length > 200)
  ) {
    throw new Error("De actieve thema-ID is ongeldig.");
  }
  if (
    accentColor !== null &&
    (typeof accentColor !== "string" ||
      !/^#[0-9a-f]{6}$/i.test(accentColor))
  ) {
    throw new Error("De accentkleur moet een hexkleur van zes cijfers zijn.");
  }
  if (
    contrastColor !== "auto" &&
    contrastColor !== "black" &&
    contrastColor !== "white"
  ) {
    throw new Error("De contrastinstelling wordt niet ondersteund.");
  }

  return {
    format: "education-portal-theme-settings",
    version: 1,
    themes,
    settings: {
      activeThemeId:
        typeof activeThemeId === "string" ? activeThemeId.trim() : null,
      accentColor,
      contrastColor,
    },
  };
}
