import { stripHtmlTags } from './dataConfig';

const NOISE_WORDS = new Set([
  'new', 'product', 'products', 'item', 'items', 'grade', 'pure', 'best', 'quality',
  'agro', 'agri', 'agriculture', 'agricultural', 'powder', 'liquid', 'gel', 'granules',
  'granule', 'solution', 'conc', 'concentrate', 'concentrated', 'pack', 'packing',
  'bag', 'bags', 'bottle', 'bottles', 'drum', 'drums', 'can', 'cans', 'pouch',
  'kg', 'kgs', 'gm', 'gms', 'g', 'ltr', 'ltrs', 'litre', 'litres', 'liter', 'liters', 'l', 'ml',
]);

// Functional tokens that indicate distinctly different product types even when sharing a brand prefix
// e.g. "Mikcon super Micronutrient" vs "Mikcon super Biostimulant"
const FUNCTIONAL_TYPE_GROUPS = {
  micronutrient: ['micronutrient', 'micronutrients', 'chelated', 'edta', 'zinc', 'boron', 'ferrous', 'magnesium', 'calcium'],
  biostimulant: ['biostimulant', 'biostimulants', 'amino', 'seaweed', 'zyme', 'sticker', 'spreader'],
  macronutrient: ['macronutrient', 'macronutrients', 'npk', 'urea', 'dap', 'mop'],
  herbicide: ['herbicide', 'herbicides', 'weedicide', 'weed'],
  fungicide: ['fungicide', 'fungicides'],
  insecticide: ['insecticide', 'insecticides', 'larvicide'],
  biofertilizer: ['biofertilizer', 'biofertilizers'],
  biopesticide: ['biopesticide', 'biopesticides'],
  humic: ['humic', 'humate'],
  fulvic: ['fulvic'],
};

const FUNCTIONAL_WORD_TO_GROUP = new Map();
Object.entries(FUNCTIONAL_TYPE_GROUPS).forEach(([group, words]) => {
  words.forEach(w => FUNCTIONAL_WORD_TO_GROUP.set(w, group));
});

const CATEGORY_INFERENCE_RULES = [
  {
    category: 'Biopesticides',
    patterns: [
      /\btrichoderma\b/i, /\bpseudomonas\b/i, /\bmetar+h?izium\b/i, /\bpaecilo/i,
      /\bbeauveria\b/i, /\bverticillium\b/i, /\bneem\b/i, /\bazadirachtin\b/i,
      /\bbiopesticide/i, /\bmikderma\b/i, /\bmikmeta\b/i, /\bmikpaecilo\b/i,
      /\bmikbass\b/i, /\bbt\b/i, /\bnpv\b/i,
    ],
  },
  {
    category: 'Biofertilizers',
    patterns: [
      /\bbio[\s-]?fertilizer/i, /\bpsb\b/i, /\bkmb\b/i, /\bazotobacter\b/i,
      /\bazospirillum\b/i, /\brhizobium\b/i, /\bacetobacter\b/i, /\bmycorrhiza/i,
      /\bconsortium\b/i, /\bmikphate\b/i, /\bmiktash\b/i, /\bpotash\s+mobiliz/i,
      /\bphosphate\s+solubiliz/i, /\bbio\s+npk\b/i,
    ],
  },
  {
    category: 'Humic Acid',
    patterns: [/\bhumic\b/i, /\bpotassium\s+humate\b/i, /\bmikhume\b/i],
  },
  {
    category: 'Fulvic Acids',
    patterns: [/\bfulvic\b/i],
  },
  {
    category: 'Herbicides',
    patterns: [/\bherbicide/i, /\bweedicide/i, /\bgoweed\b/i, /\bweedrop\b/i, /\bweed\b/i],
  },
  {
    category: 'Micronutrients',
    patterns: [
      /\bmicronutrient/i, /\bboron\b/i, /\bboromik\b/i, /\bzinc\b/i, /\bferrous\b/i,
      /\bchelated\b/i, /\bedta\b/i, /\bmanganese\b/i, /\bmolybdenum\b/i,
    ],
  },
  {
    category: 'Macronutrients',
    patterns: [
      /\bmacronutrient/i, /\b19[:\- ]19[:\- ]19\b/i, /\b13[:\- ]0[:\- ]45\b/i,
      /\b0[:\- ]52[:\- ]34\b/i, /\b0[:\- ]0[:\- ]50\b/i, /\b12[:\- ]61[:\- ]0\b/i,
      /\bmikpotash\b/i,
    ],
  },
  {
    category: 'Chemical Pesticides',
    patterns: [
      /\bpesticide/i, /\bfungicide/i, /\binsecticide/i, /\bimidacloprid\b/i,
      /\bchlorpyrifos\b/i, /\bthiamethoxam\b/i, /\bcarbendazim\b/i, /\bmanch?ozeb\b/i,
    ],
  },
  {
    category: 'Biostimulants',
    patterns: [
      /\bbiostimulant/i, /\bamino\b/i, /\bseaweed\b/i, /\bsilicone\b/i,
      /\bsticker\b/i, /\bspreader\b/i, /\bmikbond\b/i, /\bmikcon\b/i,
      /\bmaximizer\b/i, /\bmikboost\b/i, /\borganic\s+carbon\b/i, /\bzyme\b/i,
    ],
  },
];

/**
 * Strip `[NEW]`, HTML tags, and trailing pack-size segments from a raw product name
 * while keeping meaningful concentrations (e.g. `300PPM`, `10000 PPM`) intact.
 */
export function cleanProductDisplayName(raw) {
  let s = stripHtmlTags(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^(?:\[\s*NEW\s*\]|NEW\s*[:-])\s*/i, '').trim();
  // Remove trailing pack sizes such as "- 50 Kg Bag", "- 25 Kg", "(500 ml)", "1 Ltr"
  s = s.replace(/\s*[-–—|,:]\s*\d+(?:\.\d+)?\s*(?:kg|kgs|gm|gms|g|ltr|ltrs|litre|litres|liter|liters|l|ml)(?:\s+(?:bag|bags|bottle|bottles|pack|drum|can|pouch))?\s*$/i, '').trim();
  s = s.replace(/\s*\(\s*\d+(?:\.\d+)?\s*(?:kg|kgs|gm|gms|g|ltr|ltrs|litre|litres|liter|liters|l|ml)(?:\s+(?:bag|bags|bottle|bottles|pack|drum|can|pouch))?\s*\)\s*$/i, '').trim();
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Infer a likely agri/CRM category from product keywords when catalog category is missing.
 */
export function inferProductCategory(rawName) {
  const clean = cleanProductDisplayName(rawName);
  if (!clean) return 'Other / Unlinked';
  for (const rule of CATEGORY_INFERENCE_RULES) {
    if (rule.patterns.some(re => re.test(clean))) {
      return rule.category;
    }
  }
  return 'Other / Unlinked';
}

/**
 * Damerau-Levenshtein edit distance (optimal string alignment) for typo-tolerant matching.
 */
export function editDistance(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (s1 === s2) return 0;
  if (!s1.length) return s2.length;
  if (!s2.length) return s1.length;

  const len1 = s1.length;
  const len2 = s2.length;
  const d = Array.from({ length: len1 + 1 }, () => new Array(len2 + 1).fill(0));

  for (let i = 0; i <= len1; i++) d[i][0] = i;
  for (let j = 0; j <= len2; j++) d[0][j] = j;

  for (let i = 1; i <= len1; i++) {
    for (let j = 1; j <= len2; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      let val = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && s1[i - 1] === s2[j - 2] && s1[i - 2] === s2[j - 1]) {
        val = Math.min(val, d[i - 2][j - 2] + cost);
      }
      d[i][j] = val;
    }
  }
  return d[len1][len2];
}

function areSingleTokensFuzzyMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a[0] !== b[0]) return false;
  const maxLen = Math.max(a.length, b.length);
  const minLen = Math.min(a.length, b.length);
  if (minLen < 5) return false;
  const dist = editDistance(a, b);
  if (maxLen <= 7) return dist <= 1;
  return dist <= 2 && dist / maxLen <= 0.25;
}

function tokenizeWords(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/(\d+)\s+(ppm|%|w\/w|w\/v|v\/v)\b/gi, '$1$2')
    .replace(/[^a-z0-9:%/]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Extract structured descriptors from any product string so matching preserves
 * active grades/concentrations (`300ppm` vs `10000ppm`) and functional types
 * (`micronutrient` vs `biostimulant`) while bridging minor spelling/punctuation/parenthetical differences.
 */
export function parseProductString(rawName) {
  const cleaned = cleanProductDisplayName(rawName);
  if (!cleaned) {
    return {
      raw: '',
      cleaned: '',
      compact: '',
      basePart: '',
      baseCompact: '',
      qualifiers: [],
      tokens: [],
      coreTokens: [],
      primaryToken: '',
      specTokens: [],
      functionalGroups: [],
    };
  }

  const parenMatches = [];
  const withoutParens = cleaned.replace(/\(([^)]+)\)/g, (_, inner) => {
    const t = inner.trim();
    if (t) parenMatches.push(t);
    return ' ';
  }).replace(/\s+/g, ' ').trim();

  // Split around `-`, `:`, `|`, `/` when acting as separator between brand & scientific/variant descriptor
  const sepParts = withoutParens.split(/\s*[-–—:|/]+\s*|\s*-(?=[A-Za-z])/).map(s => s.trim()).filter(Boolean);
  const basePart = sepParts[0] || withoutParens;
  const extraQualifiers = sepParts.slice(1);
  const qualifiers = [...extraQualifiers, ...parenMatches].filter(Boolean);

  const tokens = tokenizeWords(cleaned);
  const coreTokens = tokens.filter(t => !NOISE_WORDS.has(t));
  const baseTokens = tokenizeWords(basePart).filter(t => !NOISE_WORDS.has(t));
  const effectiveCore = coreTokens.length > 0 ? coreTokens : tokens;
  const primaryToken = (baseTokens[0] || effectiveCore[0] || '');

  // Concentration / NPK grade tokens that distinguish distinct formulations
  const specTokens = Array.from(new Set(
    tokens.filter(t =>
      /^\d+(?:\.\d+)?(?:ppm|%|w\/w|w\/v)$/i.test(t) ||
      /^\d{1,2}:\d{1,2}:\d{1,2}$/.test(t)
    ).map(t => t.toLowerCase())
  )).sort();

  const functionalGroups = Array.from(new Set(
    tokens.map(t => FUNCTIONAL_WORD_TO_GROUP.get(t)).filter(Boolean)
  )).sort();

  const compact = effectiveCore.join('').replace(/[^a-z0-9]/g, '');
  const baseCompact = (baseTokens.length ? baseTokens : tokenizeWords(basePart))
    .join('')
    .replace(/[^a-z0-9]/g, '');

  return {
    raw: String(rawName || '').trim(),
    cleaned,
    compact,
    basePart,
    baseCompact,
    qualifiers,
    tokens,
    coreTokens: effectiveCore,
    primaryToken,
    specTokens,
    functionalGroups,
  };
}

function hasSpecConflict(a, b) {
  if (!a?.specTokens?.length || !b?.specTokens?.length) return false;
  return a.specTokens.join('|') !== b.specTokens.join('|');
}

function hasFunctionalConflict(a, b) {
  if (!a?.functionalGroups?.length || !b?.functionalGroups?.length) return false;
  const setB = new Set(b.functionalGroups);
  const overlap = a.functionalGroups.some(g => setB.has(g));
  return !overlap;
}

export function normalizeCatalogAliases(aliasesField) {
  if (Array.isArray(aliasesField)) {
    return aliasesField.map(s => String(s || '').trim()).filter(Boolean);
  }
  if (typeof aliasesField === 'string') {
    return aliasesField.split(/[,|\n]/).map(s => s.trim()).filter(Boolean);
  }
  return [];
}

/**
 * Simple canonical signature key for quick variant comparison without full corpus context.
 */
export function canonicalProductKey(rawName) {
  const parsed = parseProductString(rawName);
  if (!parsed.cleaned) return '';
  if (parsed.specTokens.length > 0) {
    return `${parsed.baseCompact || parsed.compact}__${parsed.specTokens.join('_')}`;
  }
  if (parsed.functionalGroups.length > 0 && parsed.baseCompact) {
    return `${parsed.baseCompact}__${parsed.functionalGroups.join('_')}`;
  }
  return parsed.baseCompact || parsed.compact || parsed.cleaned.toLowerCase();
}

/**
 * Determine whether two product strings refer to the same canonical product.
 */
export function areProductsEquivalent(nameA, nameB, products = []) {
  const cleanA = cleanProductDisplayName(nameA);
  const cleanB = cleanProductDisplayName(nameB);
  if (!cleanA || !cleanB) return false;
  if (cleanA.toLowerCase() === cleanB.toLowerCase()) return true;

  if (Array.isArray(products) && products.length > 0) {
    const resolver = createProductResolver({ products });
    const resA = resolver.resolve(nameA);
    const resB = resolver.resolve(nameB);
    if (resA.canonicalKey && resB.canonicalKey && resA.canonicalKey === resB.canonicalKey) {
      return true;
    }
  }

  const pA = parseProductString(cleanA);
  const pB = parseProductString(cleanB);
  if (hasSpecConflict(pA, pB)) return false;
  if (hasFunctionalConflict(pA, pB)) return false;

  if (pA.compact && pA.compact === pB.compact) return true;

  // Base-brand comparison when neither has conflicting specs/functional qualifiers
  if (
    pA.primaryToken && pB.primaryToken &&
    pA.primaryToken.length >= 5 && pB.primaryToken.length >= 5 &&
    !NOISE_WORDS.has(pA.primaryToken) && !NOISE_WORDS.has(pB.primaryToken)
  ) {
    // Compare primary tokens safely
    const samePrimary = pA.primaryToken === pB.primaryToken || areSingleTokensFuzzyMatch(pA.primaryToken, pB.primaryToken);
    if (samePrimary) {
      const aHasOnlyBrandOrSub = pA.qualifiers.length === 0 || pB.qualifiers.length === 0
        || pA.qualifiers.some(qa => pB.qualifiers.some(qb => {
          const tA = tokenizeWords(qa);
          const tB = tokenizeWords(qb);
          return tA.some(x => tB.some(y => x === y || areSingleTokensFuzzyMatch(x, y)));
        }));
      if (aHasOnlyBrandOrSub) return true;
    }
  }

  return false;
}

/**
 * Build a CRM-wide smart Product Identity Resolver using Catalog products, explicit aliases,
 * and historical Lead/Invoice variant evidence (`Mikderma (Trichoderma Viride)` -> `Mikderma`,
 * `miknmonas -Pseudomonas` -> `Mikmonas -Pseudomonas`, etc.).
 */
export function createProductResolver({ products = [], leads = [], invoiceHistory = [] } = {}) {
  const safeProducts = Array.isArray(products) ? products.filter(p => p?.name && String(p.name).trim()) : [];
  const safeLeads = Array.isArray(leads) ? leads : [];
  const safeInvoices = Array.isArray(invoiceHistory) ? invoiceHistory : [];

  // Index catalog products
  const catalogEntries = safeProducts.map(product => {
    const parsed = parseProductString(product.name);
    const aliases = normalizeCatalogAliases(product.aliases).map(parseProductString).filter(a => a.cleaned);
    return {
      product,
      parsed,
      aliases,
      canonicalKey: `cat:${product.id || parsed.compact || parsed.cleaned.toLowerCase()}`,
    };
  });

  // Lookup helpers for exact/normalized matches on catalog entries
  const exactMap = new Map();
  const compactMap = new Map();
  catalogEntries.forEach(entry => {
    const addKey = (p) => {
      const low = p.cleaned.toLowerCase();
      if (low && !exactMap.has(low)) exactMap.set(low, entry);
      if (p.compact && !compactMap.has(p.compact)) compactMap.set(p.compact, entry);
    };
    addKey(entry.parsed);
    entry.aliases.forEach(addKey);
  });

  // Match a parsed string directly against catalogEntries using deterministic -> fuzzy tiers
  const matchCatalogEntry = (parsed, allowPrimaryOnlyFallback = true) => {
    if (!parsed || !parsed.cleaned || catalogEntries.length === 0) return null;

    // 1. Exact cleaned or compact match (highest confidence)
    const low = parsed.cleaned.toLowerCase();
    if (exactMap.has(low)) {
      return { entry: exactMap.get(low), confidence: 1.0, matchType: 'exact' };
    }
    if (parsed.compact && compactMap.has(parsed.compact)) {
      return { entry: compactMap.get(parsed.compact), confidence: 0.99, matchType: 'normalized' };
    }

    // 2. Check basePart exact/compact match against catalog (e.g. "Mikderma (Trichoderma Viride)" -> "Mikderma")
    if (parsed.basePart) {
      const baseParsed = parseProductString(parsed.basePart);
      if (baseParsed.compact && compactMap.has(baseParsed.compact)) {
        const candidate = compactMap.get(baseParsed.compact);
        if (!hasSpecConflict(parsed, candidate.parsed) && !hasFunctionalConflict(parsed, candidate.parsed)) {
          // Make sure no OTHER catalog entry is a closer multi-token match (e.g., Neem oil 10000 PPM vs Neem oil 300PPM)
          return { entry: candidate, confidence: 0.96, matchType: 'base-brand' };
        }
      }
    }

    // 3. Score every catalog entry on prefix / primaryToken / fuzzy similarity
    const scored = [];
    for (const entry of catalogEntries) {
      const cat = entry.parsed;
      if (hasSpecConflict(parsed, cat)) continue;
      if (hasFunctionalConflict(parsed, cat)) continue;

      // If catalog specifies a concentration token (e.g. Neem oil 300PPM) and multiple catalog items
      // share the base ("neemoil"), require raw candidate to specify compatible specTokens
      if (cat.specTokens.length > 0 && parsed.specTokens.length === 0) {
        const siblingsWithSameBase = catalogEntries.filter(
          other => other !== entry && other.parsed.baseCompact && other.parsed.baseCompact === cat.baseCompact
        );
        if (siblingsWithSameBase.length > 0) continue;
      }

      let score = 0;
      let matchType = '';

      // Compact prefix (e.g. "Mikderma-Trichoderma" -> "Mikderma", or "Mikmonas" -> "Mikmonas -Pseudomonas")
      if (cat.baseCompact && parsed.baseCompact && cat.baseCompact === parsed.baseCompact && cat.baseCompact.length >= 4) {
        score = Math.max(score, 0.95);
        matchType = 'base-exact';
      } else if (
        cat.compact && parsed.compact &&
        cat.compact.length >= 5 && parsed.compact.length >= 5 &&
        (parsed.compact.startsWith(cat.compact) || (allowPrimaryOnlyFallback && cat.compact.startsWith(parsed.compact)))
      ) {
        // Ensure word boundary or primary token alignment
        if (
          parsed.primaryToken === cat.primaryToken ||
          areSingleTokensFuzzyMatch(parsed.primaryToken, cat.primaryToken)
        ) {
          score = Math.max(score, 0.93);
          matchType = 'prefix-brand';
        }
      }

      // Typo-tolerant primary token match (e.g. "miknmonas -Pseudomonas" -> "Mikmonas -Pseudomonas",
      // "mikderm" -> "Mikderma", "Mikmeta - Metarrizium" -> "Mikmeta")
      if (
        parsed.primaryToken && cat.primaryToken &&
        !NOISE_WORDS.has(parsed.primaryToken) && !NOISE_WORDS.has(cat.primaryToken) &&
        parsed.primaryToken.length >= 5 && cat.primaryToken.length >= 5 &&
        areSingleTokensFuzzyMatch(parsed.primaryToken, cat.primaryToken)
      ) {
        // Check extra qualifier compatibility if catalog has qualifiers
        const catExtras = cat.coreTokens.slice(1);
        const candExtras = parsed.coreTokens.slice(1);
        if (catExtras.length > 0 && candExtras.length > 0) {
          const anyExtraMatch = candExtras.some(ce => catExtras.some(ke => ce === ke || areSingleTokensFuzzyMatch(ce, ke)));
          if (anyExtraMatch) {
            score = Math.max(score, 0.92);
            matchType = matchType || 'fuzzy-qualified';
          }
        } else {
          // Single-token brand matched (`miknmonas -Pseudomonas` vs `Mikmonas -Pseudomonas` or `Mikderma` vs `mikderm`)
          score = Math.max(score, 0.89);
          matchType = matchType || 'fuzzy-primary';
        }
      }

      // Check explicit aliases with same base-prefix/fuzzy rules
      for (const al of entry.aliases) {
        if (hasSpecConflict(parsed, al) || hasFunctionalConflict(parsed, al)) continue;
        if (al.compact && parsed.compact && al.compact === parsed.compact) {
          score = Math.max(score, 0.98);
          matchType = 'alias';
        } else if (
          al.primaryToken && parsed.primaryToken &&
          al.primaryToken.length >= 5 &&
          areSingleTokensFuzzyMatch(parsed.primaryToken, al.primaryToken) &&
          (al.coreTokens.length === 1 || parsed.coreTokens.some(t => al.coreTokens.slice(1).includes(t)))
        ) {
          score = Math.max(score, 0.9);
          matchType = 'alias-fuzzy';
        }
      }

      if (score > 0) {
        scored.push({ entry, score, matchType });
      }
    }

    if (scored.length === 0) return null;
    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    // Reject ambiguous exact ties between two distinct catalog entries
    if (scored.length > 1 && Math.abs(scored[0].score - scored[1].score) < 0.02 && scored[0].entry !== scored[1].entry) {
      return null;
    }
    return { entry: best.entry, confidence: best.score, matchType: best.matchType };
  };

  // Auto-discover parenthetical / separator alias mappings from existing CRM leads & invoices
  // e.g. seeing "Mikderma (Trichoderma Viride)" teaches that "[NEW] Trichoderma Viride" maps to Catalog "Mikderma"
  // as long as only ONE catalog product owns that qualifier phrase!
  const allObservedNames = new Set();
  const collectName = (n) => {
    const clean = cleanProductDisplayName(n);
    if (clean) allObservedNames.add(clean);
  };
  safeLeads.forEach(l => {
    collectName(l?.linkedProduct);
    collectName(l?.product);
    if (Array.isArray(l?.productList)) {
      l.productList.forEach(it => {
        collectName(it?.linkedProduct);
        collectName(it?.name);
      });
    }
  });
  safeInvoices.forEach(inv => {
    const latest = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
    if (Array.isArray(latest?.items)) {
      latest.items.forEach(it => {
        collectName(it?.linkedProduct);
        collectName(it?.name);
      });
    }
  });

  const qualifierClaims = new Map(); // qualifierCompact -> Set<canonicalKey>
  const catalogByKey = new Map(catalogEntries.map(e => [e.canonicalKey, e]));

  // Seed claims from explicit catalog names that contain qualifiers (e.g. "Mikmonas -Pseudomonas")
  catalogEntries.forEach(entry => {
    entry.parsed.qualifiers.forEach(q => {
      const qp = parseProductString(q);
      if (qp.compact && qp.compact.length >= 4 && !NOISE_WORDS.has(qp.compact)) {
        if (!qualifierClaims.has(qp.compact)) qualifierClaims.set(qp.compact, new Set());
        qualifierClaims.get(qp.compact).add(entry.canonicalKey);
      }
      qp.coreTokens.forEach(tok => {
        if (tok.length >= 5 && !NOISE_WORDS.has(tok) && !FUNCTIONAL_WORD_TO_GROUP.has(tok)) {
          if (!qualifierClaims.has(tok)) qualifierClaims.set(tok, new Set());
          qualifierClaims.get(tok).add(entry.canonicalKey);
        }
      });
    });
  });

  // Enrich claims from historical CRM pairs like "Mikderma (Trichoderma Viride)"
  allObservedNames.forEach(name => {
    const parsed = parseProductString(name);
    if (parsed.qualifiers.length === 0) return;
    const catHit = matchCatalogEntry(parsed, true);
    if (!catHit) return;
    parsed.qualifiers.forEach(q => {
      const qp = parseProductString(q);
      if (qp.compact && qp.compact.length >= 5 && !NOISE_WORDS.has(qp.compact) && !FUNCTIONAL_WORD_TO_GROUP.has(qp.compact)) {
        if (!qualifierClaims.has(qp.compact)) qualifierClaims.set(qp.compact, new Set());
        qualifierClaims.get(qp.compact).add(catHit.entry.canonicalKey);
      }
      if (qp.coreTokens.length === 1) {
        const tok = qp.coreTokens[0];
        if (tok.length >= 6 && !NOISE_WORDS.has(tok) && !FUNCTIONAL_WORD_TO_GROUP.has(tok)) {
          if (!qualifierClaims.has(tok)) qualifierClaims.set(tok, new Set());
          qualifierClaims.get(tok).add(catHit.entry.canonicalKey);
        }
      }
    });
  });

  const uniqueLearnedAliases = new Map();
  qualifierClaims.forEach((owners, qualKey) => {
    if (owners.size === 1) {
      const [ownerKey] = Array.from(owners);
      const entry = catalogByKey.get(ownerKey);
      if (entry) uniqueLearnedAliases.set(qualKey, entry);
    }
  });

  // Uncatalogued clustering for names that do NOT match any catalog product
  const uncataloguedClusters = new Map(); // clusterKey -> { displayName, parsed, variants: Set<string> }
  const uncataloguedNameToCluster = new Map();

  const registerUncatalogued = (rawCleaned) => {
    const parsed = parseProductString(rawCleaned);
    if (!parsed.cleaned) return null;

    // Look for existing compatible cluster
    for (const [ckey, cluster] of uncataloguedClusters.entries()) {
      const cp = cluster.parsed;
      if (hasSpecConflict(parsed, cp)) continue;
      if (hasFunctionalConflict(parsed, cp)) continue;

      if (parsed.compact && parsed.compact === cp.compact) {
        cluster.variants.add(parsed.cleaned);
        if (parsed.cleaned.length < cluster.displayName.length && parsed.specTokens.length === cp.specTokens.length) {
          cluster.displayName = parsed.cleaned;
        }
        uncataloguedNameToCluster.set(parsed.cleaned.toLowerCase(), ckey);
        return ckey;
      }

      if (
        parsed.primaryToken && cp.primaryToken &&
        parsed.primaryToken.length >= 5 && cp.primaryToken.length >= 5 &&
        !NOISE_WORDS.has(parsed.primaryToken) && !NOISE_WORDS.has(cp.primaryToken) &&
        areSingleTokensFuzzyMatch(parsed.primaryToken, cp.primaryToken)
      ) {
        cluster.variants.add(parsed.cleaned);
        // Prefer plain base name (e.g. "Mikmeta" instead of "Mikmeta - Metarrizium") when available
        if (parsed.qualifiers.length < cp.qualifiers.length) {
          cluster.displayName = parsed.cleaned;
          cluster.parsed = parsed;
        }
        uncataloguedNameToCluster.set(parsed.cleaned.toLowerCase(), ckey);
        return ckey;
      }
    }

    const specSuffix = parsed.specTokens.length ? `__${parsed.specTokens.join('_')}` : '';
    const fnSuffix = parsed.functionalGroups.length ? `__${parsed.functionalGroups.join('_')}` : '';
    const newKey = `uncat:${parsed.baseCompact || parsed.compact || parsed.cleaned.toLowerCase()}${specSuffix}${fnSuffix}`;
    if (!uncataloguedClusters.has(newKey)) {
      uncataloguedClusters.set(newKey, {
        displayName: parsed.cleaned,
        parsed,
        variants: new Set([parsed.cleaned]),
      });
    } else {
      uncataloguedClusters.get(newKey).variants.add(parsed.cleaned);
    }
    uncataloguedNameToCluster.set(parsed.cleaned.toLowerCase(), newKey);
    return newKey;
  };

  // Pre-seed uncatalogued clusters across known dataset so "Mikmeta" vs "Mikmeta - Metarrizium"
  // picks the cleanest representative name deterministically regardless of processing order
  const seedQueue = Array.from(allObservedNames).sort((a, b) => a.length - b.length);
  seedQueue.forEach(name => {
    const parsed = parseProductString(name);
    if (!parsed.cleaned) return;
    if (matchCatalogEntry(parsed, true)) return;
    if (uniqueLearnedAliases.has(parsed.compact)) return;
    if (parsed.coreTokens.length === 1 && uniqueLearnedAliases.has(parsed.coreTokens[0])) return;
    registerUncatalogued(name);
  });

  const resolutionCache = new Map();

  /**
   * Resolve a raw product name (and optional explicit `linkedProduct`) to its canonical representation.
   */
  const resolve = (rawName, linkedProduct = '') => {
    const rawTrim = stripHtmlTags(rawName || '').trim();
    const linkedTrim = stripHtmlTags(linkedProduct || '').trim();
    const cacheKey = `${linkedTrim}\u0000${rawTrim}`;
    if (resolutionCache.has(cacheKey)) {
      return resolutionCache.get(cacheKey);
    }

    const candidates = [linkedTrim, rawTrim].filter(Boolean);
    for (const cand of candidates) {
      const parsed = parseProductString(cand);
      if (!parsed.cleaned) continue;

      const direct = matchCatalogEntry(parsed, true);
      if (direct) {
        const res = {
          canonicalName: direct.entry.product.name,
          canonicalKey: direct.entry.canonicalKey,
          catalogProduct: direct.entry.product,
          category: direct.entry.product.category || inferProductCategory(direct.entry.product.name),
          categoryInferred: !direct.entry.product.category,
          confidence: direct.confidence,
          matchType: cand === linkedTrim ? 'linked' : direct.matchType,
          rawCleaned: parsed.cleaned,
        };
        resolutionCache.set(cacheKey, res);
        return res;
      }

      // Check learned unique aliases (e.g. "[NEW] Trichoderma Viride" -> "Mikderma")
      const learned = uniqueLearnedAliases.get(parsed.compact)
        || (parsed.coreTokens.length === 1 ? uniqueLearnedAliases.get(parsed.coreTokens[0]) : null)
        || (parsed.coreTokens.length > 0 && parsed.coreTokens.every(t => !FUNCTIONAL_WORD_TO_GROUP.has(t))
          ? parsed.coreTokens.map(t => uniqueLearnedAliases.get(t)).find(Boolean)
          : null);
      if (learned && !hasSpecConflict(parsed, learned.parsed) && !hasFunctionalConflict(parsed, learned.parsed)) {
        const res = {
          canonicalName: learned.product.name,
          canonicalKey: learned.canonicalKey,
          catalogProduct: learned.product,
          category: learned.product.category || inferProductCategory(learned.product.name),
          categoryInferred: !learned.product.category,
          confidence: 0.88,
          matchType: 'learned-synonym',
          rawCleaned: parsed.cleaned,
        };
        resolutionCache.set(cacheKey, res);
        return res;
      }
    }

    const fallbackRaw = linkedTrim || rawTrim;
    const fallbackParsed = parseProductString(fallbackRaw);
    if (!fallbackParsed.cleaned) {
      const emptyRes = {
        canonicalName: '',
        canonicalKey: '',
        catalogProduct: null,
        category: 'Other / Unlinked',
        categoryInferred: true,
        confidence: 0,
        matchType: 'none',
        rawCleaned: '',
      };
      resolutionCache.set(cacheKey, emptyRes);
      return emptyRes;
    }

    const ckey = uncataloguedNameToCluster.get(fallbackParsed.cleaned.toLowerCase())
      || registerUncatalogued(fallbackParsed.cleaned);
    const cluster = uncataloguedClusters.get(ckey);
    const displayName = cluster?.displayName || fallbackParsed.cleaned;
    const res = {
      canonicalName: displayName,
      canonicalKey: ckey,
      catalogProduct: null,
      category: inferProductCategory(displayName),
      categoryInferred: true,
      confidence: 0.75,
      matchType: 'uncatalogued-cluster',
      rawCleaned: fallbackParsed.cleaned,
    };
    resolutionCache.set(cacheKey, res);
    return res;
  };

  /**
   * Check whether a query matches any raw product or its canonical name/aliases/category.
   */
  const matchesQuery = (rawName, query, linkedProduct = '') => {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    if (String(rawName || '').toLowerCase().includes(q)) return true;
    if (String(linkedProduct || '').toLowerCase().includes(q)) return true;
    const resolved = resolve(rawName, linkedProduct);
    if (resolved.canonicalName?.toLowerCase().includes(q)) return true;
    if (resolved.category?.toLowerCase().includes(q)) return true;
    const catAliases = normalizeCatalogAliases(resolved.catalogProduct?.aliases);
    if (catAliases.some(a => a.toLowerCase().includes(q))) return true;
    // Also tolerate 1-char typo in search query against primary token (e.g. "mikderm" -> "Mikderma")
    const qCompact = q.replace(/[^a-z0-9]/g, '');
    if (qCompact.length >= 5) {
      const candPrimary = parseProductString(resolved.canonicalName || rawName).primaryToken;
      if (candPrimary && (candPrimary.includes(qCompact) || areSingleTokensFuzzyMatch(qCompact, candPrimary))) {
        return true;
      }
    }
    return false;
  };

  /**
   * Scan CRM leads & invoices to surface variant unification stats and top uncatalogued candidates.
   */
  const auditCatalogHealth = () => {
    const unifiedToCatalog = new Map(); // canonicalName -> Set<rawVariant>
    const uncataloguedStats = new Map(); // canonicalKey -> { canonicalName, category, variants: Set, leadCount, invoiceCount, revenue }

    const touchItem = (rawName, linkedName, { isLead = false, isInvoice = false, revenue = 0 } = {}) => {
      const cleaned = cleanProductDisplayName(rawName);
      if (!cleaned) return;
      const res = resolve(rawName, linkedName);
      if (!res.canonicalName) return;
      if (res.catalogProduct) {
        if (cleaned.toLowerCase() !== res.canonicalName.toLowerCase()) {
          if (!unifiedToCatalog.has(res.canonicalName)) unifiedToCatalog.set(res.canonicalName, new Set());
          unifiedToCatalog.get(res.canonicalName).add(cleaned);
        }
      } else {
        if (!uncataloguedStats.has(res.canonicalKey)) {
          uncataloguedStats.set(res.canonicalKey, {
            canonicalKey: res.canonicalKey,
            name: res.canonicalName,
            category: res.category,
            variants: new Set(),
            leadCount: 0,
            invoiceCount: 0,
            revenue: 0,
          });
        }
        const entry = uncataloguedStats.get(res.canonicalKey);
        entry.variants.add(cleaned);
        if (isLead) entry.leadCount++;
        if (isInvoice) entry.invoiceCount++;
        entry.revenue += revenue;
      }
    };

    safeLeads.forEach(l => {
      const items = Array.isArray(l?.productList) && l.productList.length > 0
        ? l.productList
        : (l?.product ? [{ name: l.product, linkedProduct: l.linkedProduct }] : []);
      items.forEach(it => touchItem(it?.name, it?.linkedProduct || l?.linkedProduct, { isLead: true }));
    });

    safeInvoices.forEach(inv => {
      const latest = inv?.versions?.length ? inv.versions[inv.versions.length - 1] : inv;
      const items = Array.isArray(latest?.items) ? latest.items : [];
      items.forEach(it => {
        const rev = (parseFloat(it?.qty) || 1) * (parseFloat(it?.price ?? it?.rate) || 0);
        touchItem(it?.name, it?.linkedProduct, { isInvoice: true, revenue: rev });
      });
    });

    return {
      unifiedVariants: Array.from(unifiedToCatalog.entries()).map(([canonicalName, set]) => ({
        canonicalName,
        variants: Array.from(set),
      })),
      uncataloguedSuggestions: Array.from(uncataloguedStats.values())
        .map(u => ({ ...u, variants: Array.from(u.variants) }))
        .sort((a, b) => b.revenue - a.revenue || (b.leadCount + b.invoiceCount) - (a.leadCount + a.invoiceCount)),
    };
  };

  return {
    resolve,
    matchesQuery,
    auditCatalogHealth,
  };
}
