import { bookSubjects, usesGutenberg, gutenbergSeed, GUTENBERG_FAMOUS_SEED } from "./books.js";

export const SEEDS = {
  podcasts: {
    es: ["podcast conversación", "podcast entrevista", "podcast historia", "podcast actualidad"],
    fr: ["podcast conversation", "podcast interview", "podcast histoire", "podcast actualité"],
    de: ["Podcast Gespräch", "Podcast Interview", "Podcast Geschichte", "Podcast Alltag"],
    it: ["podcast conversazione", "podcast intervista", "podcast storia", "podcast attualità"],
    pt: ["podcast conversa", "podcast entrevista", "podcast história", "podcast atualidades"],
    ru: ["подкаст разговор", "подкаст интервью", "подкаст история", "подкаст новости"],
    ja: ["ポッドキャスト 雑談", "ポッドキャスト インタビュー", "ポッドキャスト 歴史", "ポッドキャスト ニュース"],
    ko: ["팟캐스트 대화", "팟캐스트 인터뷰", "팟캐스트 역사", "팟캐스트 뉴스"],
    zh: ["播客 聊天", "播客 访谈", "播客 历史", "播客 新闻"],
    ar: ["بودكاست حوار", "بودكاست مقابلة", "بودكاست تاريخ", "بودكاست أخبار"],
    en: ["podcast conversation", "podcast interview", "podcast storytelling", "podcast news"]
  },
  videos: {
    es: ["vlog diario", "reto", "un día en mi vida", "viajando", "cocinando", "experimento"],
    fr: ["vlog", "défi", "une journée avec moi", "voyage", "cuisine", "expérience"],
    de: [
      "Vlog",
      "Challenge",
      "Simplicissimus Geschichte Dokumentation",
      "ein Tag mit mir",
      "MrWissen2go Geschichte",
      "Reise",
      "Terra X History Geschichte",
      "Kochen",
      "ZDFinfo Doku Geschichte",
      "Experiment",
      "DW Doku Geschichte"
    ],
    it: ["vlog", "sfida", "una giornata con me", "viaggio", "cucina", "esperimento"],
    pt: ["vlog", "desafio", "um dia comigo", "viagem", "cozinhando", "experimento"],
    ru: ["влог", "челлендж", "день из моей жизни", "путешествие", "готовим", "эксперимент"],
    ja: ["vlog 日常", "チャレンジ", "1日密着", "旅行 vlog", "料理", "検証"],
    ko: ["브이로그", "챌린지", "하루 일상", "여행 브이로그", "요리", "실험"],
    zh: ["vlog 日常", "挑战", "一天vlog", "旅行vlog", "做饭", "实验"],
    ar: ["فلوق", "تحدي", "يوم في حياتي", "رحلة", "طبخ", "تجربة"],
    en: ["vlog", "challenge", "day in my life", "travel vlog", "cooking", "experiment"]
  },
  books: [
    "fiction", "novel", "short stories", "poetry", "history", "biography", "fantasy",
    "mystery", "science fiction", "children's stories", "philosophy", "adventure"
  ]
};

/* Fisher-Yates shuffle so every page load starts from a different query. */
function shuffle(list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function seedsForTab(tab, language) {
  if (tab === "books") {
    // Project Gutenberg covers these languages with fully readable, public-
    // domain titles. A curated classics seed leads (so famous books like
    // Machiavelli's "Der Fürst" or 孫子兵法 show first) followed by a random
    // catalogue page, so every feed creation also surfaces new books.
    if (usesGutenberg(language)) return [GUTENBERG_FAMOUS_SEED, gutenbergSeed(language)];
    // Other languages fall back to curated target-language literary subjects,
    // so every result is genuinely in the learning language. They are shuffled
    // for variety.
    const subjects = bookSubjects(language);
    return subjects.length ? shuffle(subjects) : shuffle(SEEDS.books);
  }
  const collection = SEEDS[tab] || {};
  return shuffle(collection[language] || collection.en);
}
