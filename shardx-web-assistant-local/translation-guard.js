(function (root) {
  "use strict";

  // Conservative output screening, not a claim of universal language detection.
  // Names, units and URLs are neutral; foreign sentences must not become sendable
  // just because another sentence contains a Spanish accent or greeting.
  const vocab = {
    en: "hello thanks thank please sir madam dear i my you your you're yours we our he she they their it it's the this that these those is am are was were be been have has had did does not don't doesn't didn't isn't aren't won't shouldn't wouldn't couldn't should would could will must with without from of for to on in at as an and or if when where how all both yesterday tomorrow during before after until because every each first then take taken medication medicine treatment recovery need needs want can",
    es: "hola gracias favor usted ustedes señor señora ayer mañana durante antes después porque para pero del las los una uno unos unas que está están estar este esta estos estas debe debes deben puede puedes pueden quiero quiere tenga tengo tienes tiene tienen tomó tomar medicamento medicamentos tratamiento recuperación primero cada por sin sus su tu tú muy bien días cómo también sí sea eso estamos hemos he ha han yo nosotros nuestro nuestros él ella salud",
    fr: "bonjour merci vous votre vos êtes avec chez ceci cela aujourd'hui demain pourquoi veuillez avez avons prendre médicament traitement",
    pt: "obrigado obrigada você vocês não isso então seu sua seus suas hoje amanhã também deve tomar remédio tratamento",
    de: "hallo danke bitte nicht sind ist haben ihre dieser diese das und für mit morgen gestern",
    it: "ciao grazie buongiorno lei sono della degli una questo questa perché puoi deve prendere medicina",
  };
  const wordsByLanguage = Object.fromEntries(Object.entries(vocab).map(([language, words]) => [
    language, new Set(words.normalize("NFC").split(" ")),
  ]));
  // Words genuinely shared with Spanish must not count as foreign evidence.
  const sharedSpanish = new Set("a al de el en es la no me mi se si te con dos un una uno para por tomar tratamiento medicina bien".split(" "));
  const neutral = new Set("ok okay pdf api id md dr mr ms mg ml kg cm mm b12 tts ai voxcpm2 whatsapp iphone".split(" "));

  // High-impact, unambiguous terms seen in the user's Chinese/Spanish workflow.
  // This is a bounded consistency check, not a general semantic proof. Never
  // silently replace output words: reject substitutions and let the caller retry.
  const criticalSpanishTerms = [
    [/阴茎|陰莖/u, /\bpene\b|\bmiembro viril\b|(?:^|[^\p{L}])[oó]rgano (?:sexual|genital) masculino\b/iu],
    [/前列腺/u, /\bpr[oó]stata\b/iu],
    [/海绵体|海綿體/u, /\bcuerpos? cavernosos?\b/iu],
  ];

  function matches(text, target, sourceText = "") {
    const value = String(text || "").trim();
    if (!value || !target || target === "auto") return false;
    if (target === "es" && criticalSpanishTerms.some(([source, translated]) =>
      source.test(String(sourceText)) && !translated.test(value))) return false;
    const prose = value.replace(/https?:\/\/[^\s]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "");
    if (!/\p{L}/u.test(prose)) return true;
    const han = /\p{Script=Han}/u.test(prose);
    const kana = /[\u3040-\u30ff]/.test(prose);
    const hangul = /\p{Script=Hangul}/u.test(prose);
    const cyrillic = /\p{Script=Cyrillic}/u.test(prose);
    const arabic = /\p{Script=Arabic}/u.test(prose);
    const devanagari = /\p{Script=Devanagari}/u.test(prose);
    const thai = /\p{Script=Thai}/u.test(prose);
    if (target === "zh-CN" || target === "zh-TW") return han && !kana && !hangul && !cyrillic && !arabic && !devanagari && !thai;
    if (target === "ja") return (kana || han) && !hangul && !cyrillic && !arabic && !devanagari && !thai;
    if (target === "ko") return hangul && !kana && !cyrillic && !arabic && !devanagari && !thai;
    if (target === "ru") return cyrillic && !han && !kana && !hangul && !arabic && !devanagari && !thai;
    if (target === "ar") return arabic && !han && !kana && !hangul && !cyrillic && !devanagari && !thai;
    if (target === "hi") return devanagari && !han && !kana && !hangul && !cyrillic && !arabic && !thai;
    if (target === "th") return thai && !han && !kana && !hangul && !cyrillic && !arabic && !devanagari;
    if (han || kana || hangul || cyrillic || arabic || devanagari || thai
      || /[^\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\p{Z}\s]/u.test(prose)) return false;
    if (target !== "en" && /\bgood (morning|afternoon|evening|night)\b/i.test(prose)) return false;
    // An English honorific may be part of an unchanged name ("Mr. Smith"),
    // but an honorific immediately followed by punctuation is not a name.
    if (target !== "en" && /\b(?:mr|mrs|ms)\.\s*[,;:¿¡]/i.test(prose)) return false;
    // Split by sentence AND clause. A single target-language marker elsewhere
    // must not excuse a complete foreign-language clause.
    const clauses = prose.normalize("NFC").replace(/[’‘]/g, "'").split(/[.!?;:,\n\r。！？；：，]+/u);
    for (const clause of clauses) {
      const tokens = (clause.toLocaleLowerCase().match(/\p{Script=Latin}+(?:'\p{Script=Latin}+)*/gu) || [])
        .filter(word => !neutral.has(word));
      if (!tokens.length) continue;
      for (const [language, vocabulary] of Object.entries(wordsByLanguage)) {
        if (language === target) continue;
        const hits = tokens.filter(word => vocabulary.has(word)
          && !(target === "es" && sharedSpanish.has(word))
          && !wordsByLanguage[target]?.has(word));
        const distinct = new Set(hits).size;
        // Two independent foreign cues reject a clause, including short mixed
        // clauses; a standalone greeting, salutation or politeness marker also
        // rejects "Sir, <Spanish>" without rejecting names like Sir Isaac Newton.
        if (distinct >= 2 || (tokens.length <= 2 && hits.some(word =>
          /^(hello|thanks|please|sir|madam|hola|gracias|bonjour|merci|obrigado|obrigada|hallo|danke|ciao|grazie)$/.test(word)))) return false;
      }
    }
    return true;
  }

  root.ShardXTranslationGuard = Object.freeze({ matches });
})(globalThis);
