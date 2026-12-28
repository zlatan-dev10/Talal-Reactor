// languages.js - language metadata mirrored from the extension's common.js.
export const LANGS = [
  { code: "es", name: "Spanish", bcp47: "es-ES" },
  { code: "en", name: "English", bcp47: "en-US" },
  { code: "fr", name: "French", bcp47: "fr-FR" },
  { code: "de", name: "German", bcp47: "de-DE" },
  { code: "it", name: "Italian", bcp47: "it-IT" },
  { code: "pt", name: "Portuguese", bcp47: "pt-BR" },
  { code: "ru", name: "Russian", bcp47: "ru-RU" },
  { code: "ja", name: "Japanese", bcp47: "ja-JP" },
  { code: "ko", name: "Korean", bcp47: "ko-KR" },
  { code: "zh", name: "Chinese", bcp47: "zh-CN" },
  { code: "ar", name: "Arabic", bcp47: "ar-SA" }
];

export function langName(code) {
  const l = LANGS.find((x) => x.code === code);
  return l ? l.name : code;
}

export function langToBcp47(code) {
  const l = LANGS.find((x) => x.code === code);
  return l ? l.bcp47 : code;
}

// Languages that ship a bundled offline dictionary in public/data.
export const OFFLINE_DICT_LANGS = ["es", "en", "fr", "de", "it", "pt", "ru", "ja", "ko", "zh", "ar"];
