/**
 * Pure TypeScript Porter Stemmer with consonant-preceded y->i refinement
 * (preserves vowel+y roots like deploy/delay/enjoy across inflections).
 */
const STEP2_SUFFIXES = {
    ational: "ate",
    tional: "tion",
    enci: "ence",
    anci: "ance",
    izer: "ize",
    bli: "ble",
    alli: "al",
    entli: "ent",
    eli: "e",
    ousli: "ous",
    ization: "ize",
    ation: "ate",
    ator: "ate",
    alism: "al",
    iveness: "ive",
    fulness: "ful",
    ousness: "ous",
    aliti: "al",
    iviti: "ive",
    biliti: "ble",
    logi: "log",
};
const STEP3_SUFFIXES = {
    icate: "ic",
    ative: "",
    alize: "al",
    iciti: "ic",
    ical: "ic",
    ful: "",
    ness: "",
};
const C = "[^aeiou]";
const V = "[aeiouy]";
const CS = `${C}[^aeiouy]*`;
const VS = `${V}[aeiou]*`;
const RE_M_GT_0 = new RegExp(`^(${CS})?${VS}${CS}`);
const RE_M_EQ_1 = new RegExp(`^(${CS})?${VS}${CS}(${VS})?$`);
const RE_M_GT_1 = new RegExp(`^(${CS})?${VS}${CS}${VS}${CS}`);
const RE_HAS_VOWEL = new RegExp(`^(${CS})?${V}`);
const RE_STEP1A_SS_IES = /^(.+?)(ss|i)es$/;
const RE_STEP1A_S = /^(.+?)([^s])s$/;
const RE_STEP1B_EED = /^(.+?)eed$/;
const RE_STEP1B_ED_ING = /^(.+?)(ed|ing)$/;
const RE_STEP1B_AT_BL_IZ = /(at|bl|iz)$/;
const RE_STEP1B_DOUBLE_C = /([^aeiouylsz])\1$/;
const RE_STEP1B_STAR_O = new RegExp(`^${CS}${V}[^aeiouwxy]$`);
const RE_STEP1C_Y = /^(.+?)([^aeiou])y$/;
const RE_STEP2 = /^(.+?)(ational|tional|enci|anci|izer|bli|alli|entli|eli|ousli|ization|ation|ator|alism|iveness|fulness|ousness|aliti|iviti|biliti|logi)$/;
const RE_STEP3 = /^(.+?)(icate|ative|alize|iciti|ical|ful|ness)$/;
const RE_STEP4 = /^(.+?)(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/;
const RE_STEP4_ION = /^(.+?)(s|t)(ion)$/;
const RE_STEP5A_E = /^(.+?)e$/;
const RE_STEP5B_LL = /ll$/;
function applyStep1(word) {
    let w = word;
    if (RE_STEP1A_SS_IES.test(w)) {
        w = w.replace(RE_STEP1A_SS_IES, "$1$2");
    }
    else if (RE_STEP1A_S.test(w)) {
        w = w.replace(RE_STEP1A_S, "$1$2");
    }
    let match = RE_STEP1B_EED.exec(w);
    if (match) {
        const stem = match[1];
        if (RE_M_GT_0.test(stem)) {
            w = w.slice(0, -1);
        }
    }
    else {
        match = RE_STEP1B_ED_ING.exec(w);
        if (match) {
            const stem = match[1];
            if (RE_HAS_VOWEL.test(stem)) {
                w = stem;
                if (RE_STEP1B_AT_BL_IZ.test(w)) {
                    w += "e";
                }
                else if (RE_STEP1B_DOUBLE_C.test(w)) {
                    w = w.slice(0, -1);
                }
                else if (RE_STEP1B_STAR_O.test(w)) {
                    w += "e";
                }
            }
        }
    }
    match = RE_STEP1C_Y.exec(w);
    if (match) {
        const prefix = match[1];
        const prevConsonant = match[2];
        const stem = prefix + prevConsonant;
        if (stem.length >= 2 || RE_HAS_VOWEL.test(stem)) {
            w = `${stem}i`;
        }
    }
    return w;
}
function applyStep2To5(word) {
    let w = word;
    let match = RE_STEP2.exec(w);
    if (match) {
        const stem = match[1];
        const suffix = match[2];
        if (RE_M_GT_0.test(stem)) {
            w = stem + STEP2_SUFFIXES[suffix];
        }
    }
    match = RE_STEP3.exec(w);
    if (match) {
        const stem = match[1];
        const suffix = match[2];
        if (RE_M_GT_0.test(stem)) {
            w = stem + STEP3_SUFFIXES[suffix];
        }
    }
    match = RE_STEP4.exec(w);
    if (match) {
        const stem = match[1];
        if (RE_M_GT_1.test(stem)) {
            w = stem;
        }
    }
    else {
        match = RE_STEP4_ION.exec(w);
        if (match) {
            const stem = match[1] + match[2];
            if (RE_M_GT_1.test(stem)) {
                w = stem;
            }
        }
    }
    match = RE_STEP5A_E.exec(w);
    if (match) {
        const stem = match[1];
        if (RE_M_GT_1.test(stem) || (RE_M_EQ_1.test(stem) && !RE_STEP1B_STAR_O.test(stem))) {
            w = stem;
        }
    }
    if (RE_STEP5B_LL.test(w) && RE_M_GT_1.test(w)) {
        w = w.slice(0, -1);
    }
    return w;
}
/**
 * Compute the Porter stem of an English ASCII word.
 * Non-alphabetic or short (`< 3` chars) inputs are returned lowercased unchanged.
 */
export function porterStem(word) {
    const lower = word.toLowerCase();
    if (lower.length < 3 || !/^[a-z]+$/.test(lower)) {
        return lower;
    }
    return applyStep2To5(applyStep1(lower));
}
//# sourceMappingURL=porter.js.map