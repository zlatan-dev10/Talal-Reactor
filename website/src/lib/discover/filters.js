const LESSON_TERMS = [
  "grammar", "grammatik", "grammaire", "grammatica", "gramática", "gramatica", "грамматик", "文法", "语法", "語法", "문법", "قواعد",
  "vocabulary", "vocabulario", "vocabulaire", "vokabeln", "vocabolario", "vocabulário", "単語", "어휘", "词汇", "مفردات",
  "lesson", "lección", "lecciones", "leçon", "lektion", "lezione", "aula de", "урок", "レッスン", "授業", "수업", "课程", "教程", "درس",
  "tutorial", "curso de", "cours de", "corso di", "курс", "for beginners", "para principiantes", "pour débutants", "für anfänger",
  "per principianti", "para iniciantes", "для начинающих", "初心者", "초보", "初学者", "للمبتدئين", "esl", "ielts", "toefl", "dele",
  "delf", "dalf", "goethe", "testdaf", "telc", "jlpt", "topik", "hsk", "cils", "celi", "cefr"
];
const LEARN_TERMS = ["learn", "aprend", "apprend", "lern", "impar", "учи", "изуча", "学", "勉強", "배우", "공부", "تعلم"];
const LANGUAGE_TERMS = [
  "spanish", "español", "castellano", "french", "français", "german", "deutsch", "italian", "italiano",
  "portuguese", "português", "russian", "русск", "japanese", "日本語", "korean", "한국어", "chinese",
  "中文", "汉语", "arabic", "عربي", "english", "inglés", "anglais", "englisch"
];
const BOOK_SUBJECT_TERMS = ["grammar", "dictionaries", "language and languages", "study and teaching", "textbooks", "readers"];
const LANGUAGE_SCRIPTS = {
  ja: /[\u3040-\u30ff]/,
  ko: /[\uac00-\ud7af]/,
  zh: /[\u4e00-\u9fff]/,
  ru: /[\u0400-\u04ff]/,
  ar: /[\u0600-\u06ff]/
};
const STOP_WORDS = {
  es: [" el ", " la ", " los ", " las ", " una ", " que ", " para ", " con ", " por ", " muy "],
  fr: [" le ", " la ", " les ", " une ", " des ", " que ", " pour ", " avec ", " est ", " dans "],
  de: [" der ", " die ", " das ", " ein ", " eine ", " und ", " mit ", " für ", " ist ", " nicht "],
  it: [" il ", " lo ", " la ", " gli ", " una ", " che ", " per ", " con ", " non ", " sono "],
  pt: [" o ", " a ", " os ", " as ", " uma ", " que ", " para ", " com ", " não ", " são "],
  en: [" the ", " a ", " an ", " and ", " is ", " are ", " with ", " for ", " this ", " that "]
};
const MARC_TO_ISO1 = {
  spa: "es", eng: "en", fre: "fr", fra: "fr", ger: "de", deu: "de", ita: "it",
  por: "pt", rus: "ru", jpn: "ja", kor: "ko", chi: "zh", zho: "zh", ara: "ar"
};

const normalized = (value) => String(value || "").toLocaleLowerCase();

export function isLanguageLesson(item, kind = "video") {
  const title = normalized(item && item.title);
  const tags = Array.isArray(item && item.tags) ? item.tags.join(" ") : String(item && item.tags || "");
  const channel = normalized(item && item.channel);
  const searchable = [title, normalized(tags), channel].join(" ");
  if (LESSON_TERMS.some((term) => searchable.includes(term))) return true;
  if (
    LEARN_TERMS.some((term) => title.includes(term)) &&
    LANGUAGE_TERMS.some((term) => title.includes(term))
  ) return true;
  if (kind === "book") {
    const subjects = Array.isArray(item && item.subjects) ? item.subjects.join(" ") : "";
    const bookText = [title, normalized(subjects)].join(" ");
    if (BOOK_SUBJECT_TERMS.some((term) => bookText.includes(term))) return true;
  }
  return false;
}

function primaryLanguage(value) {
  return String(value || "").toLowerCase().split(/[-_]/)[0];
}

function heuristicLanguage(item) {
  const text = " " + normalized([item && item.title, item && item.channel].join(" ")) + " ";
  for (const [language, script] of Object.entries(LANGUAGE_SCRIPTS)) {
    if (script.test(text)) {
      if (language === "zh" && /[\u3040-\u30ff\uac00-\ud7af]/.test(text)) continue;
      return language;
    }
  }
  let bestLanguage = "";
  let bestScore = 0;
  let tied = false;
  for (const [language, words] of Object.entries(STOP_WORDS)) {
    const score = words.reduce((sum, word) => sum + (text.includes(word) ? 1 : 0), 0);
    if (score > bestScore) {
      bestLanguage = language;
      bestScore = score;
      tied = false;
    } else if (score && score === bestScore) {
      tied = true;
    }
  }
  return bestScore >= 2 && !tied ? bestLanguage : "";
}

export function matchesLanguage(item, language) {
  const explicit = item && (item.defaultAudioLanguage || item.defaultLanguage || item.language);
  if (explicit) {
    const primary = primaryLanguage(explicit);
    return (MARC_TO_ISO1[primary] || primary) === language;
  }
  const heuristic = heuristicLanguage(item);
  return !heuristic || heuristic === language;
}

export function acceptVideo(item, language, type) {
  const minimum = type === "podcasts" ? 20 * 60 : 4 * 60;
  return item.duration >= minimum &&
    item.liveBroadcastContent !== "live" &&
    item.liveBroadcastContent !== "upcoming" &&
    !isLanguageLesson(item) &&
    matchesLanguage(item, language);
}

export function acceptBook(item, language) {
  if (isLanguageLesson(item, "book")) return false;
  // For non-Latin target languages the OpenLibrary metadata is unreliable, so a
  // Latin-only title is treated as evidence the book is not in the target
  // language, while the target script itself is a strong acceptance signal.
  const script = LANGUAGE_SCRIPTS[language];
  if (script) {
    const title = String((item && item.title) || "");
    if (script.test(title)) return true;
    if (/[A-Za-z]/.test(title)) return false;
  }
  return matchesLanguage(item, language);
}
