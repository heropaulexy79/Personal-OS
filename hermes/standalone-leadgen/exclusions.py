"""
Deterministic, fail-closed personal-exclusion loader, normalizer, and matcher
for the Standalone Hermes Agency Lead-Generation Agent (v1.4.0).

Security & privacy invariants:
  - Zero third-party dependencies (Python 3.12+ stdlib only).
  - Fails closed (`ExclusionConfigError`) if `personal_exclusions.json` is missing,
    unreadable, empty, malformed JSON, schema-invalid, or contains any disabled
    or empty rule.
  - Normalizes Unicode (NFKC), case (casefold), punctuation/apostrophes, corporate
    suffixes, domains, URLs (including shared-host paths), email addresses/domains,
    Nigerian & international phone/WhatsApp numbers, and social handles.
  - Checks structured candidate fields, unknown/extra raw payload fields, embedded
    mentions inside free-text fields, and post-merge update projections before any
    database write occurs.
  - Never exposes private exclusion names, aliases, domains, contacts, or candidate
    PII in rejection messages, logs, or reports.
"""

from __future__ import annotations

import json
import re
import unicodedata
import urllib.parse
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, FrozenSet, List, Optional, Sequence, Set, Tuple

from scoring import SHARED_HOSTS

EXPECTED_SCHEMA_VERSION = 1

RULE_ID_RE = re.compile(r"^[A-Za-z0-9_\-]{2,64}$")
CATEGORY_RE = re.compile(r"^[A-Za-z0-9_\-]{2,64}$")

ALLOWED_TOP_KEYS: FrozenSet[str] = frozenset({
    "schema_version",
    "fail_closed",
    "rules",
    "description",
    "updated_at",
})

RULE_MATCH_LIST_KEYS: Tuple[str, ...] = (
    "business_names",
    "company_only_names",
    "aliases",
    "domains",
    "urls",
    "emails",
    "email_domains",
    "phones",
    "handles",
)

ALLOWED_RULE_KEYS: FrozenSet[str] = frozenset(
    ("rule_id", "category", "enabled", "notes", "required_industry_keywords") + RULE_MATCH_LIST_KEYS
)

# Structured business-identity fields ONLY (never person/contact or free-text fields)
STRUCTURED_COMPANY_IDENTITY_FIELDS: FrozenSet[str] = frozenset({
    "company_name",
    "normalized_name",
    "business",
    "business_name",
    "brand",
    "parent_company",
})

# Structured industry/category fields ONLY (never observations/outreach/free text)
STRUCTURED_INDUSTRY_FIELDS: Tuple[str, ...] = ("industry", "sector", "category")

CORPORATE_STOPWORDS: FrozenSet[str] = frozenset({
    "ltd",
    "limited",
    "plc",
    "inc",
    "incorporated",
    "llc",
    "llp",
    "corp",
    "corporation",
    "co",
    "company",
    "nigeria",
    "nigerian",
    "ng",
    "lagos",
    "enterprise",
    "enterprises",
    "ventures",
    "holdings",
    "group",
    "international",
    "global",
})

APOSTROPHE_QUOTES_RE = re.compile(r"['’`\"“”]+")
AMP_PLUS_RE = re.compile(r"[&+]")
NON_WORD_RE = re.compile(r"[^\w\s]+|_", re.UNICODE)
WHITESPACE_RE = re.compile(r"\s+")

# Embedded token extractors for free-text candidate fields
EMBEDDED_URL_RE = re.compile(
    r"(?:https?://[^\s<>'\"()\[\]{}]+|www\.[A-Za-z0-9.\-]+\.[A-Za-z]{2,}(?:/[^\s<>'\"()\[\]{}]*)?|"
    r"(?:wa\.me|cal\.com|calendly\.com|linktr\.ee|instagram\.com|facebook\.com|fb\.com)/[A-Za-z0-9._\-/%?=&]+)",
    re.IGNORECASE,
)
EMBEDDED_EMAIL_RE = re.compile(
    r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,24}\b"
)
EMBEDDED_BARE_DOMAIN_RE = re.compile(
    r"\b(?:[A-Za-z0-9\-]+\.)+(?:com|ng|org|net|io|co|app|online|store|shop|africa|biz|info)(?:\.[A-Za-z]{2,3})?\b",
    re.IGNORECASE,
)
EMBEDDED_PHONE_RE = re.compile(
    r"(?:\+?\d[\d\s\-().]{6,20}\d)"
)
EMBEDDED_HANDLE_RE = re.compile(
    r"(?:^|[\s(])@([A-Za-z0-9._]{3,40})\b"
)

SOCIAL_HANDLE_HOSTS: FrozenSet[str] = frozenset({
    "instagram.com",
    "facebook.com",
    "fb.com",
    "linktr.ee",
    "cal.com",
    "calendly.com",
    "x.com",
    "twitter.com",
    "tiktok.com",
})


class ExclusionConfigError(RuntimeError):
    """
    Raised when the personal-exclusion configuration cannot be loaded or fails
    strict schema validation. Messages are intentionally generic/categorical so
    raw configuration contents are never echoed into logs or reports.
    """

    def __init__(self, code: str, detail: str):
        self.code = code
        self.detail = detail
        super().__init__(f"{code}: {detail}")


@dataclass(frozen=True)
class PersonalExclusionMatch:
    """Redacted result of a deterministic personal-exclusion hit."""

    rule_id: str
    category: str
    matched_field: str

    def redacted_reason(self) -> str:
        return (
            f"Excluded by restricted personal-exclusion policy "
            f"(rule={self.rule_id}, category={self.category}, surface={self.matched_field})."
        )

    def to_redacted_rejection(self) -> Dict[str, Any]:
        return {
            "company_name": "[REDACTED_PERSONAL_EXCLUSION]",
            "website_url": None,
            "reason": self.redacted_reason(),
            "rule_id": self.rule_id,
            "category": self.category,
            "matched_field": self.matched_field,
        }


def _nfkc_casefold(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold().strip()


def canonicalize_text_tokens(text: Optional[str]) -> str:
    """
    Normalizes Unicode (NFKC), casefolds, expands `&`/`+` to `and`, strips
    apostrophes/quotes directly (so `Koko's` == `Kokos`), strips punctuation,
    and collapses whitespace.
    """
    if not text or not isinstance(text, str):
        return ""
    s = _nfkc_casefold(text)
    if not s:
        return ""
    s = AMP_PLUS_RE.sub(" and ", s)
    s = APOSTROPHE_QUOTES_RE.sub("", s)
    s = NON_WORD_RE.sub(" ", s)
    return WHITESPACE_RE.sub(" ", s).strip()


def canonicalize_entity_name_keys(text: Optional[str]) -> FrozenSet[str]:
    """
    Produces normalized entity-name keys:
      1. Full normalized token sequence.
      2. Core token sequence with corporate/geographic suffixes removed (provided
         the remaining core is meaningfully specific: >= 4 non-space chars).
      3. Concatenated spaceless key (e.g. 'washamclean' == 'wash am clean') when >= 6 chars.
    """
    full = canonicalize_text_tokens(text)
    if not full or len(full) < 2:
        return frozenset()

    keys: Set[str] = {full}
    compact_full = full.replace(" ", "")
    if len(compact_full) >= 6:
        keys.add(compact_full)

    tokens = [t for t in full.split(" ") if t and t not in CORPORATE_STOPWORDS]
    if tokens:
        core = " ".join(tokens)
        compact_core = core.replace(" ", "")
        if len(compact_core) >= 4:
            keys.add(core)
        if len(compact_core) >= 6:
            keys.add(compact_core)
    return frozenset(keys)


def _normalize_host(raw_host: Optional[str]) -> Optional[str]:
    if not raw_host:
        return None
    h = _nfkc_casefold(raw_host).rstrip(".")
    if h.startswith("www."):
        h = h[4:]
    if not h or "." not in h or " " in h:
        return None
    try:
        h = h.encode("idna").decode("ascii").lower()
    except UnicodeError:
        return None
    if "." not in h:
        return None
    return h


def _is_shared_hostname(host: str) -> bool:
    for shared in SHARED_HOSTS:
        if host == shared or host.endswith("." + shared):
            return True
    return False


def canonicalize_domain_key(url_or_domain: Optional[str]) -> Optional[str]:
    """Extracts a normalized hostname (`example.com.ng`) from a domain or URL."""
    if not url_or_domain or not isinstance(url_or_domain, str):
        return None
    raw = _nfkc_casefold(url_or_domain)
    if not raw or "@" in raw.split("/")[0]:
        return None
    candidate = raw if "://" in raw else f"https://{raw}"
    try:
        parsed = urllib.parse.urlparse(candidate)
    except ValueError:
        return None
    return _normalize_host(parsed.hostname)


def canonicalize_url_prefix_key(url_val: Optional[str]) -> Optional[str]:
    """
    Normalizes a URL to `<host>` or `<host>/<clean_path>` (without scheme, `www.`,
    port, query string, fragment, or trailing slash) so path-scoped exclusions
    like `cal.com/excluded-slug` match `https://www.cal.com:443/excluded-slug/book?x=1`.
    """
    if not url_val or not isinstance(url_val, str):
        return None
    raw = _nfkc_casefold(url_val)
    if not raw:
        return None
    candidate = raw if "://" in raw else f"https://{raw}"
    try:
        parsed = urllib.parse.urlparse(candidate)
    except ValueError:
        return None
    host = _normalize_host(parsed.hostname)
    if not host:
        return None
    path = urllib.parse.unquote(parsed.path or "").strip("/")
    path = re.sub(r"/+", "/", path).casefold()
    return f"{host}/{path}" if path else host


def canonicalize_email_key(raw_email: Optional[str]) -> Optional[Tuple[str, str]]:
    """Returns `(normalized_email, normalized_domain)` or None."""
    if not raw_email or not isinstance(raw_email, str):
        return None
    s = _nfkc_casefold(raw_email)
    if s.startswith("mailto:"):
        s = s[7:].split("?", 1)[0].strip()
    if s.count("@") != 1 or " " in s:
        return None
    local, dom_raw = s.split("@", 1)
    local = local.strip()
    dom = _normalize_host(dom_raw)
    if not local or not dom:
        return None
    return f"{local}@{dom}", dom


def canonicalize_phone_key(raw_phone: Optional[str]) -> Optional[str]:
    """
    Canonicalizes phone and WhatsApp strings (including `tel:` and `wa.me/` links)
    into digit-only canonical keys, unifying Nigerian `0[789][01]XXXXXXXX` and
    `+234[789][01]XXXXXXXX` to `234[789][01]XXXXXXXX`.
    """
    if not raw_phone or not isinstance(raw_phone, str):
        return None
    s = _nfkc_casefold(raw_phone)
    if "wa.me/" in s:
        after = s.split("wa.me/", 1)[1].split("?", 1)[0].split("/", 1)[0]
        s = after
    elif "phone=" in s and "whatsapp" in s:
        try:
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(s).query)
            if qs.get("phone"):
                s = qs["phone"][0]
        except ValueError:
            pass
    elif s.startswith("tel:") or s.startswith("whatsapp:"):
        s = s.split(":", 1)[1]

    digits = re.sub(r"\D+", "", s)
    if digits.startswith("00") and len(digits) > 9:
        digits = digits[2:]
    if len(digits) == 11 and digits[0] == "0" and digits[1] in ("7", "8", "9") and digits[2] in ("0", "1"):
        digits = "234" + digits[1:]
    elif len(digits) == 14 and digits.startswith("2340") and digits[4] in ("7", "8", "9"):
        digits = "234" + digits[4:]

    if len(digits) < 7 or len(digits) > 15:
        return None
    return digits


def canonicalize_handle_keys(raw_handle: Optional[str]) -> FrozenSet[str]:
    """
    Normalizes social/booking handles from `@handle`, bare `handle`, or profile URLs
    (`instagram.com/handle`, `cal.com/handle`, `linktr.ee/handle`, etc.).
    """
    if not raw_handle or not isinstance(raw_handle, str):
        return frozenset()
    s = _nfkc_casefold(raw_handle)
    if not s or "@" in s and not s.startswith("@") and "://" not in s:
        # Likely an email address rather than a handle
        return frozenset()

    if "://" in s or any(s.startswith(h + "/") or s.startswith("www." + h + "/") for h in SOCIAL_HANDLE_HOSTS):
        candidate = s if "://" in s else f"https://{s}"
        try:
            parsed = urllib.parse.urlparse(candidate)
            host = _normalize_host(parsed.hostname)
            first_seg = urllib.parse.unquote(parsed.path or "").strip("/").split("/", 1)[0].lstrip("@").strip()
            if host and first_seg and len(first_seg) >= 3 and first_seg not in ("p", "reel", "stories", "pages", "send", "share"):
                for sh in SOCIAL_HANDLE_HOSTS:
                    if host == sh or host.endswith("." + sh):
                        return frozenset({first_seg, f"{sh}:{first_seg}"})
        except ValueError:
            return frozenset()
        return frozenset()

    clean = s.lstrip("@").strip().strip("/")
    if len(clean) >= 3 and re.match(r"^[a-z0-9._\-]{3,64}$", clean) and "." not in clean:
        return frozenset({clean})
    if len(clean) >= 3 and s.startswith("@") and re.match(r"^[a-z0-9._\-]{3,64}$", clean):
        return frozenset({clean})
    return frozenset()


@dataclass(frozen=True)
class _CompiledExclusionRule:
    rule_id: str
    category: str
    name_keys: FrozenSet[str]
    company_only_name_keys: FrozenSet[str]
    required_industry_keywords: Tuple[str, ...]
    phrase_sequences: Tuple[str, ...]
    domains: FrozenSet[str]
    url_prefixes: FrozenSet[str]
    emails: FrozenSet[str]
    email_domains: FrozenSet[str]
    phones: FrozenSet[str]
    handles: FrozenSet[str]


def _require_str_list(rule_obj: Dict[str, Any], key: str, rule_id: str) -> List[str]:
    raw = rule_obj.get(key)
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ExclusionConfigError(
            "EXCLUSION_CONFIG_INVALID",
            f"Rule '{rule_id}' field '{key}' must be a list of non-empty strings.",
        )
    out: List[str] = []
    for idx, item in enumerate(raw):
        if not isinstance(item, str) or not item.strip():
            raise ExclusionConfigError(
                "EXCLUSION_CONFIG_INVALID",
                f"Rule '{rule_id}' field '{key}[{idx}]' must be a non-empty string.",
            )
        out.append(item.strip())
    return out


class ExclusionPolicy:
    """
    Immutable, pre-compiled deterministic exclusion matcher loaded from
    `personal_exclusions.json`.
    """

    def __init__(self, rules: Sequence[_CompiledExclusionRule], source_path: Path):
        self._rules: Tuple[_CompiledExclusionRule, ...] = tuple(rules)
        self.source_path = source_path

    @property
    def rule_count(self) -> int:
        return len(self._rules)

    @classmethod
    def load(cls, path: str | Path) -> "ExclusionPolicy":
        cfg_path = Path(path)
        try:
            if not cfg_path.exists():
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_MISSING",
                    "Personal-exclusion configuration file does not exist.",
                )
            if not cfg_path.is_file():
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_UNREADABLE",
                    "Personal-exclusion configuration path is not a regular file.",
                )
            raw_text = cfg_path.read_text(encoding="utf-8")
        except ExclusionConfigError:
            raise
        except OSError as exc:
            raise ExclusionConfigError(
                "EXCLUSION_CONFIG_UNREADABLE",
                f"Personal-exclusion configuration file could not be read ({type(exc).__name__}).",
            ) from exc

        if not raw_text or not raw_text.strip():
            raise ExclusionConfigError(
                "EXCLUSION_CONFIG_EMPTY",
                "Personal-exclusion configuration file is empty.",
            )

        try:
            doc = json.loads(raw_text)
        except json.JSONDecodeError as exc:
            raise ExclusionConfigError(
                "EXCLUSION_CONFIG_MALFORMED",
                f"Personal-exclusion configuration contains invalid JSON (line {exc.lineno}).",
            ) from exc

        if not isinstance(doc, dict):
            raise ExclusionConfigError(
                "EXCLUSION_CONFIG_INVALID",
                "Personal-exclusion root must be a JSON object.",
            )

        unknown_top = set(doc.keys()) - ALLOWED_TOP_KEYS
        if unknown_top:
            raise ExclusionConfigError(
                "EXCLUSION_CONFIG_INVALID",
                f"Unknown top-level keys in personal-exclusion configuration: {sorted(unknown_top)}.",
            )

        sv = doc.get("schema_version")
        if isinstance(sv, bool) or sv != EXPECTED_SCHEMA_VERSION:
            raise ExclusionConfigError(
                "EXCLUSION_CONFIG_INVALID",
                f"Unsupported or missing schema_version (expected {EXPECTED_SCHEMA_VERSION}).",
            )

        if doc.get("fail_closed") is not True:
            raise ExclusionConfigError(
                "EXCLUSION_CONFIG_INVALID",
                "Field 'fail_closed' must be explicitly set to true.",
            )

        raw_rules = doc.get("rules")
        if not isinstance(raw_rules, list) or len(raw_rules) == 0:
            raise ExclusionConfigError(
                "EXCLUSION_CONFIG_INVALID",
                "Field 'rules' must be a non-empty list of enabled exclusion rules.",
            )

        compiled: List[_CompiledExclusionRule] = []
        seen_ids: Set[str] = set()

        for idx, r in enumerate(raw_rules):
            if not isinstance(r, dict):
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_INVALID",
                    f"Rule at index {idx} must be a JSON object.",
                )
            rid = r.get("rule_id")
            if not isinstance(rid, str) or not RULE_ID_RE.match(rid.strip()):
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_INVALID",
                    f"Rule at index {idx} has missing or invalid 'rule_id' (must match {RULE_ID_RE.pattern}).",
                )
            rid = rid.strip()
            if rid in seen_ids:
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_INVALID",
                    f"Duplicate rule_id '{rid}' in personal-exclusion configuration.",
                )
            seen_ids.add(rid)

            unknown_r = set(r.keys()) - ALLOWED_RULE_KEYS
            if unknown_r:
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_INVALID",
                    f"Rule '{rid}' has unknown keys: {sorted(unknown_r)}.",
                )

            cat = r.get("category")
            if not isinstance(cat, str) or not CATEGORY_RE.match(cat.strip()):
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_INVALID",
                    f"Rule '{rid}' has missing or invalid 'category'.",
                )
            cat = cat.strip()

            if r.get("enabled") is not True:
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_INVALID",
                    f"Rule '{rid}' must have 'enabled': true (disabled rules are forbidden).",
                )

            bnames = _require_str_list(r, "business_names", rid)
            company_only_bnames = _require_str_list(r, "company_only_names", rid)
            raw_ind_keywords = _require_str_list(r, "required_industry_keywords", rid)
            aliases = _require_str_list(r, "aliases", rid)
            doms = _require_str_list(r, "domains", rid)
            urls = _require_str_list(r, "urls", rid)
            emails = _require_str_list(r, "emails", rid)
            edoms = _require_str_list(r, "email_domains", rid)
            phones = _require_str_list(r, "phones", rid)
            handles = _require_str_list(r, "handles", rid)

            if raw_ind_keywords and not company_only_bnames:
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_INVALID",
                    f"Rule '{rid}' defines 'required_industry_keywords' without 'company_only_names'.",
                )

            ind_keywords: List[str] = []
            for raw_kw in raw_ind_keywords:
                kw_tok = canonicalize_text_tokens(raw_kw)
                if len(kw_tok.replace(" ", "")) < 2:
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' contains an invalid or empty keyword in 'required_industry_keywords'.",
                    )
                if kw_tok not in ind_keywords:
                    ind_keywords.append(kw_tok)

            company_only_keys: Set[str] = set()
            for raw_cn in company_only_bnames:
                ckeys = canonicalize_entity_name_keys(raw_cn)
                if not ckeys:
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' contains an unnormalizable company_only_names entry.",
                    )
                company_only_keys.update(ckeys)

            name_keys: Set[str] = set()
            phrases: List[str] = []
            for raw_nm in bnames + aliases:
                nkeys = canonicalize_entity_name_keys(raw_nm)
                if not nkeys:
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' contains an unnormalizable business_names/aliases entry.",
                    )
                name_keys.update(nkeys)
                tok = canonicalize_text_tokens(raw_nm)
                if len(tok.replace(" ", "")) >= 4:
                    phrases.append(tok)
                core_toks = [t for t in tok.split(" ") if t and t not in CORPORATE_STOPWORDS]
                core_phrase = " ".join(core_toks)
                if len(core_phrase.replace(" ", "")) >= 5 and core_phrase not in phrases:
                    phrases.append(core_phrase)

            dom_keys: Set[str] = set()
            url_keys: Set[str] = set()
            for raw_d in doms:
                # If a path was placed in `domains` on a shared host, reject as invalid schema
                # so the operator places path-scoped URLs in `urls` instead of blocking all of cal.com.
                d = canonicalize_domain_key(raw_d)
                if not d or _is_shared_hostname(d):
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' contains invalid or shared-platform hostname in 'domains' (use 'urls' or 'handles' for shared hosts).",
                    )
                dom_keys.add(d)

            for raw_u in urls:
                uk = canonicalize_url_prefix_key(raw_u)
                dk = canonicalize_domain_key(raw_u)
                if not uk or not dk:
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' contains invalid URL in 'urls'.",
                    )
                if _is_shared_hostname(dk) and "/" not in uk:
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' shared-host entry in 'urls' must include a profile/booking path.",
                    )
                url_keys.add(uk)

            email_keys: Set[str] = set()
            for raw_e in emails:
                ep = canonicalize_email_key(raw_e)
                if not ep:
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' contains invalid email address in 'emails'.",
                    )
                email_keys.add(ep[0])

            edom_keys: Set[str] = set()
            for raw_ed in edoms:
                ed = canonicalize_domain_key(raw_ed.lstrip("@"))
                if not ed:
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' contains invalid domain in 'email_domains'.",
                    )
                edom_keys.add(ed)

            phone_keys: Set[str] = set()
            for raw_p in phones:
                pk = canonicalize_phone_key(raw_p)
                if not pk:
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' contains invalid phone number in 'phones'.",
                    )
                phone_keys.add(pk)

            handle_keys: Set[str] = set()
            for raw_h in handles:
                hks = canonicalize_handle_keys(raw_h)
                if not hks:
                    clean_h = _nfkc_casefold(raw_h).lstrip("@").strip("/")
                    if len(clean_h) >= 3 and re.match(r"^[a-z0-9._\-]{3,64}$", clean_h):
                        hks = frozenset({clean_h})
                if not hks:
                    raise ExclusionConfigError(
                        "EXCLUSION_CONFIG_INVALID",
                        f"Rule '{rid}' contains invalid handle in 'handles'.",
                    )
                handle_keys.update(hks)

            total_identifiers = (
                len(name_keys)
                + len(company_only_keys)
                + len(dom_keys)
                + len(url_keys)
                + len(email_keys)
                + len(edom_keys)
                + len(phone_keys)
                + len(handle_keys)
            )
            if total_identifiers == 0:
                raise ExclusionConfigError(
                    "EXCLUSION_CONFIG_INVALID",
                    f"Rule '{rid}' defines zero matchable identifiers.",
                )

            compiled.append(
                _CompiledExclusionRule(
                    rule_id=rid,
                    category=cat,
                    name_keys=frozenset(name_keys),
                    company_only_name_keys=frozenset(company_only_keys),
                    required_industry_keywords=tuple(ind_keywords),
                    phrase_sequences=tuple(phrases),
                    domains=frozenset(dom_keys),
                    url_prefixes=frozenset(url_keys),
                    emails=frozenset(email_keys),
                    email_domains=frozenset(edom_keys),
                    phones=frozenset(phone_keys),
                    handles=frozenset(handle_keys),
                )
            )

        return cls(compiled, cfg_path)

    def _match_domain(self, host: str, rule: _CompiledExclusionRule) -> bool:
        for rd in rule.domains:
            if host == rd or host.endswith("." + rd):
                return True
        return False

    def _match_email_domain(self, host: str, rule: _CompiledExclusionRule) -> bool:
        for rd in rule.domains:
            if host == rd or host.endswith("." + rd):
                return True
        for ed in rule.email_domains:
            if host == ed or host.endswith("." + ed):
                return True
        return False

    def _match_url_prefix(self, url_key: str, rule: _CompiledExclusionRule) -> bool:
        for ru in rule.url_prefixes:
            if url_key == ru or url_key.startswith(ru + "/"):
                return True
        return False

    def _check_string_value(
        self,
        field_label: str,
        raw_val: str,
        *,
        treat_as_entity_name: bool = False,
    ) -> Optional[PersonalExclusionMatch]:
        s = raw_val.strip()
        if not s:
            return None

        # 1. Direct entity-name / alias key check on name-bearing fields
        if treat_as_entity_name:
            cand_nkeys = canonicalize_entity_name_keys(s)
            if cand_nkeys:
                for rule in self._rules:
                    if cand_nkeys & rule.name_keys:
                        return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        # 2. Direct email check
        ep = canonicalize_email_key(s)
        if ep:
            em_norm, em_dom = ep
            for rule in self._rules:
                if em_norm in rule.emails or self._match_email_domain(em_dom, rule):
                    return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        # 3. Direct URL / domain check
        if "://" in s or "/" in s or "." in s:
            uk = canonicalize_url_prefix_key(s)
            dk = canonicalize_domain_key(s)
            if dk or uk:
                for rule in self._rules:
                    if dk and self._match_domain(dk, rule):
                        return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)
                    if uk and self._match_url_prefix(uk, rule):
                        return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        # 4. Direct phone / WhatsApp check (including wa.me links)
        pk = canonicalize_phone_key(s)
        if pk:
            for rule in self._rules:
                if pk in rule.phones:
                    return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        # 5. Direct social/booking handle check
        hks = canonicalize_handle_keys(s)
        if hks:
            for rule in self._rules:
                if hks & rule.handles:
                    return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        # 6. Embedded token scanning across free text (URLs, emails, domains, phones, handles, aliases)
        for m_em in EMBEDDED_EMAIL_RE.findall(s):
            ep2 = canonicalize_email_key(m_em)
            if ep2:
                for rule in self._rules:
                    if ep2[0] in rule.emails or self._match_email_domain(ep2[1], rule):
                        return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        for m_url in EMBEDDED_URL_RE.findall(s):
            cleaned_u = m_url.rstrip(".,;:!?'\"")
            uk2 = canonicalize_url_prefix_key(cleaned_u)
            dk2 = canonicalize_domain_key(cleaned_u)
            pk2 = canonicalize_phone_key(cleaned_u)
            hk2 = canonicalize_handle_keys(cleaned_u)
            for rule in self._rules:
                if dk2 and self._match_domain(dk2, rule):
                    return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)
                if uk2 and self._match_url_prefix(uk2, rule):
                    return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)
                if pk2 and pk2 in rule.phones:
                    return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)
                if hk2 and (hk2 & rule.handles):
                    return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        for m_dom in EMBEDDED_BARE_DOMAIN_RE.findall(s):
            dk3 = canonicalize_domain_key(m_dom)
            if dk3:
                for rule in self._rules:
                    if self._match_domain(dk3, rule):
                        return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        for m_ph in EMBEDDED_PHONE_RE.findall(s):
            pk3 = canonicalize_phone_key(m_ph)
            if pk3:
                for rule in self._rules:
                    if pk3 in rule.phones:
                        return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        for m_hd in EMBEDDED_HANDLE_RE.findall(s):
            hk3 = canonicalize_handle_keys("@" + m_hd)
            if hk3:
                for rule in self._rules:
                    if hk3 & rule.handles:
                        return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        norm_tokens = canonicalize_text_tokens(s)
        if norm_tokens:
            padded = f" {norm_tokens} "
            compact_text = norm_tokens.replace(" ", "")
            for rule in self._rules:
                for phrase in rule.phrase_sequences:
                    if f" {phrase} " in padded:
                        return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)
                    compact_phrase = phrase.replace(" ", "")
                    if len(compact_phrase) >= 7 and compact_phrase in compact_text:
                        return PersonalExclusionMatch(rule.rule_id, rule.category, field_label)

        return None

    def _walk_value(
        self,
        field_label: str,
        value: Any,
        *,
        treat_as_entity_name: bool = False,
    ) -> Optional[PersonalExclusionMatch]:
        if value is None or isinstance(value, (bool, int, float)):
            return None
        if isinstance(value, str):
            return self._check_string_value(
                field_label,
                value,
                treat_as_entity_name=treat_as_entity_name,
            )
        if isinstance(value, (list, tuple)):
            for item in value:
                hit = self._walk_value(field_label, item, treat_as_entity_name=treat_as_entity_name)
                if hit is not None:
                    return hit
            return None
        if isinstance(value, dict):
            for k, v in value.items():
                sub_label = f"{field_label}.{k}" if field_label else str(k)
                is_name_key = str(k).lower() in (
                    "company_name",
                    "business",
                    "business_name",
                    "alias",
                    "brand",
                    "contact_name",
                    "founder",
                    "owner",
                    "parent_company",
                )
                hit = self._walk_value(sub_label, v, treat_as_entity_name=is_name_key)
                if hit is not None:
                    return hit
            return None
        return None

    def _extract_structured_industry_tokens(self, payload: Dict[str, Any]) -> str:
        """
        Extracts normalized tokens ONLY from structured industry/category fields
        (`industry`, `sector`, `category`), never from observations or free text.
        """
        parts: List[str] = []
        for field in STRUCTURED_INDUSTRY_FIELDS:
            val = payload.get(field)
            if isinstance(val, str) and val.strip():
                tok = canonicalize_text_tokens(val)
                if tok:
                    parts.append(tok)
        return " ".join(parts).strip()

    def _industry_matches_required_keywords(
        self,
        structured_industry_tokens: str,
        required_keywords: Tuple[str, ...],
    ) -> bool:
        if not required_keywords:
            return True
        if not structured_industry_tokens:
            return False
        padded = f" {structured_industry_tokens} "
        for kw in required_keywords:
            if f" {kw} " in padded:
                return True
        return False

    def check_candidate(
        self,
        payload: Dict[str, Any],
        *,
        surface_prefix: str = "",
    ) -> Optional[PersonalExclusionMatch]:
        """
        Deterministically inspects a candidate payload (or post-merge projection)
        across all structured, list, nested, and extra/unknown fields.
        Returns `PersonalExclusionMatch` on hit or `None` if clear.
        """
        if not isinstance(payload, dict):
            return None

        # 0. Structured company-only rules (never match contact_name/founder/owner or free text)
        structured_ind_tokens = self._extract_structured_industry_tokens(payload)
        for comp_field in ("company_name", "normalized_name", "business", "business_name", "brand", "parent_company"):
            raw_comp = payload.get(comp_field)
            if not isinstance(raw_comp, str) or not raw_comp.strip():
                continue
            cand_ckeys = canonicalize_entity_name_keys(raw_comp)
            if not cand_ckeys:
                continue
            for rule in self._rules:
                if not rule.company_only_name_keys:
                    continue
                if (cand_ckeys & rule.company_only_name_keys) and self._industry_matches_required_keywords(
                    structured_ind_tokens,
                    rule.required_industry_keywords,
                ):
                    label = f"{surface_prefix}.{comp_field}" if surface_prefix else comp_field
                    return PersonalExclusionMatch(rule.rule_id, rule.category, label)

        name_fields = frozenset({
            "company_name",
            "normalized_name",
            "contact_name",
            "business",
            "business_name",
            "brand",
            "alias",
            "founder",
            "owner",
            "parent_company",
        })
        skip_fields = frozenset({
            "scores",
            "do_not_contact",
            "status",
            "evidence_confidence",
            "source_type",
            "version",
            "business_opportunity_score",
            "digital_presence_gap_score",
            "commercial_potential_score",
            "evidence_of_need_score",
            "accessibility_score",
            "total_score",
        })

        # Evaluate primary identity surfaces first in deterministic order
        ordered_keys = [
            k for k in (
                "company_name",
                "website_url",
                "normalized_domain",
                "primary_source_url",
                "source_urls",
                "external_ref",
                "contact_name",
                "contact_email",
                "contact_phone",
                "contact_whatsapp",
                "contact_channel",
                "opportunity_summary",
                "suggested_service",
                "outreach_draft",
                "verified_facts",
                "observations",
                "unverified",
                "missing_info",
                "verified_facts_json",
                "observations_json",
                "unverified_json",
                "missing_info_json",
            )
            if k in payload
        ]
        remaining_keys = sorted(
            k for k in payload.keys()
            if k not in ordered_keys and k not in skip_fields
        )

        for key in ordered_keys + remaining_keys:
            val = payload.get(key)
            if val is None:
                continue
            label = f"{surface_prefix}.{key}" if surface_prefix else key
            # Unpack JSON-serialized list columns when checking post-merge SQLite rows
            if key.endswith("_json") and isinstance(val, str):
                try:
                    parsed_json = json.loads(val)
                    val = parsed_json
                except json.JSONDecodeError:
                    pass
            hit = self._walk_value(
                label,
                val,
                treat_as_entity_name=(key.lower() in name_fields),
            )
            if hit is not None:
                return hit
        return None

