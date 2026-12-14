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

  // Compare individual mentions, not a message-wide country flag. A single
  // draft can contain both unqualified pesos and an explicit denomination.
  const pesoCountries = [
    [/菲律宾|菲律賓/u, /filipin[oa]s?|philippines?/iu],
    [/墨西哥/u, /m[eé]xic(?:o|anos?)|mejicanos?/iu],
    [/阿根廷/u, /argentinos?|argentina/iu],
    [/哥伦比亚|哥倫比亞/u, /colombianos?|colombia/iu],
    [/智利/u, /chilenos?|chile/iu],
    [/古巴/u, /cubanos?|cuba/iu],
    [/乌拉圭|烏拉圭/u, /uruguayos?|uruguay/iu],
    [/多米尼加|多明尼加/u, /dominicanos?|república dominicana/iu],
  ];
  const zhCountries = pesoCountries.map(([zh]) => zh.source).join("|");
  const esCountries = pesoCountries.map(([, es]) => es.source).join("|");
  const chinesePeso = new RegExp(`(?:(?:${zhCountries})\\s*(?:的\\s*)?)?比索`, "gu");
  const spanishPeso = new RegExp(`(?<!\\p{L})(?:philippine\\s+)?pesos?\\b(?:[(\\s]+(?:de\\s+(?:las?\\s+)?)?(?:${esCountries})\\b)?`, "giu");
  const currencyCodes = /₱|(?<![a-z])(?:PHP|MXN)(?![a-z])/giu;

  function pesoMentions(text, chinese) {
    const normalized = text.normalize("NFKC");
    return Array.from(normalized.matchAll(chinese ? chinesePeso : spanishPeso), match => {
      const country = pesoCountries.findIndex(pair => pair[chinese ? 0 : 1].test(match[0]));
      const prefix = normalized.slice(Math.max(0, match.index - 40), match.index);
      const amount = prefix.trimEnd().match(/\d+(?:[., ]\d+)*$/u)?.[0]
        .replace(/[., ](?=\d{3}(?:\D|$))/gu, "").replace(",", ".");
      return { country, amount };
    });
  }

  function pesoMatches(text, target, sourceText) {
    const forward = target === "es" && sourceText.includes("比索");
    const reverse = (target === "zh-CN" || target === "zh-TW") && /pesos?\b/iu.test(sourceText);
    if (!forward && !reverse) return true;
    const zh = forward ? sourceText : text;
    const es = forward ? text : sourceText;
    const chinese = pesoMentions(zh, true);
    const spanish = pesoMentions(es, false);
    // "peso" can also mean weight, even elsewhere in a price quotation.
    const priced = spanish.filter(item => item.country >= 0 || item.amount);
    if (reverse && !chinese.length && !priced.length) return true;
    const units = spanish.length === chinese.length ? spanish : priced;
    if (chinese.length !== units.length) return false;
    const codes = value => (value.match(currencyCodes) || []).join("|").toUpperCase();
    if (codes(text) !== codes(sourceText)) return false;
    const [source, result] = forward ? [chinese, units] : [units, chinese];
    return source.every(({ country, amount }, i) => country === result[i].country
      && (!amount || amount === result[i].amount));
  }

  // In a request to wait for *my* reply, "esperaré mi respuesta" makes
  // the speaker wait for themselves. Check the reply owner, not just "yo".
  // Do not infer one owner for an entire exchange involving both parties.
  const myReply = /等(?:待)?\s*我(?:的)?\s*回[复覆復]/u;
  const yourReply = /等(?:待)?\s*[你您](?:的)?\s*回[复覆復]/u;
  const waitForMe = /\b(?:esper|aguard)(?:en?|a)\s+(?:a\s+)?mi\s+(?:respuesta|contestación)(?!\p{L})/iu;
  const selfWait = /\b(?:esperaré|espero|voy a esperar|estoy esperando|aguardaré)\s+(?:a\s+)?mi\s+(?:respuesta|contestación)\b/iu;
  const speakerReplies = /\bmi\s+(?:respuesta|contestación)(?!\p{L})|\b(?:yo\s+(?:(?:le|te|les)\s+)?|(?:le|te|les|que)\s+)(?:responda|conteste|haya respondido|haya contestado)\b/iu;

  // Missing consent is not the same as an action not taking place. Likewise
  // permission to pay later must not be rewritten as a commitment to pay.
  const noConsent = /(?:[没沒]有?|未|不曾)(?:曾|明确|明確)?(?:同意|批准|授权|授權)取消/u;
  const refusedCancellation = /\bno\s+(?:he\s+)?(?:acepté|autoricé|consentí|aprobé|accedí|aceptado|autorizado|consentido|aprobado)(?!\p{L})[^.!?;]{0,85}\bcancel(?:ar|ación)/iu;
  const payLater = /(?:再付|再支付|再付款)(?:就)?(?:可以|行了)|可以[^。！？；\n]{0,22}再(?:付|支付)/u;

  function meaningMatches(text, target, sourceText) {
    const reverse = target === "zh-CN" || target === "zh-TW";
    if (target === "es") {
      if (noConsent.test(sourceText)
        && /(?:\bno\b|\bni\b)[^.;!?]{0,28}\b(?:cancelé|he cancelado|cancelamos)(?!\p{L})/iu.test(text)) return false;
      if (payLater.test(sourceText) && /\b(?:se (?:pagarán?|liquidarán?)|pagará|deberá pagar)(?!\p{L})/iu.test(text)) return false;
    }
    if (reverse) {
      if (refusedCancellation.test(sourceText)
        && /(?:没|沒|未)(?:有)?取消/u.test(text)) return false;
      if (/\b(?:puedes? (?:pagar|liquidar)|pueden? (?:pagarse|liquidarse))\b/iu.test(sourceText)
        && /(?:将|將|必须|必須)[^。！？；\n]{0,22}(?:支付|付清|付款|结清|結清)/u.test(text)) return false;
    }
    if (target === "es" && myReply.test(sourceText) && !yourReply.test(sourceText)) {
      return !selfWait.test(text) && speakerReplies.test(text);
    }
    if (reverse && waitForMe.test(sourceText)
      && !/\b(?:tu|su)\s+respuesta\b/iu.test(sourceText)) {
      return !yourReply.test(text) && !/我(?:会|會|将|將|要)?等(?:待)?我(?:的)?回[复覆復]/u.test(text);
    }
    return true;
  }

  function matches(text, target, sourceText = "") {
    const value = String(text || "").trim();
    if (!value || !target || target === "auto") return false;
    if (!pesoMatches(value, target, String(sourceText))) return false;
    if (!meaningMatches(value, target, String(sourceText))) return false;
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

  root.ShardXTranslationGuard = Object.freeze({ matches, pesoMatches, meaningMatches });
})(globalThis);
