// Which interface languages have real translated text. Only English has it today, so the switcher stays hidden
// instead of offering ZH and ES buttons that change nothing. Add a language here only together with its strings.
// (The AI chat's own English / Roman Urdu / Urdu reply detection lives in src/ai/language.ts and is separate.)
export type UiLang = "EN" | "ZH" | "ES";
export const TRANSLATED_UI_LANGUAGES: readonly UiLang[] = ["EN"];
export const showLanguageSwitcher = (): boolean => TRANSLATED_UI_LANGUAGES.length > 1;
