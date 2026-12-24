"""Fill missing or outdated UI strings in src/translations/*.json from en.json.

To bring every language up to date at once, use scripts/sync_languages.py.

A string is sent when a language does not have it, or when its English text has
changed since it was translated (scripts/translation-sources.json remembers that).
Results are checked for matching {{placeholders}}, tags, links and alphabet; a
string that fails is left out, so the app shows English and the next run retries it.

Usage:
    python scripts/translate.py                  # all built-in languages
    python scripts/translate.py es de            # only these
    python scripts/translate.py --dry-run        # show what is missing

This uses the `claude` command and its login, so no API key is needed.
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

try:
    import anthropic  # only for the Message Batches API in extra_languages.py
except ImportError:
    anthropic = None

MODEL = "claude-haiku-5-5"
BATCH_SIZE = 60
ROOT = Path(__file__).resolve().parent.parent
TRANSLATIONS = ROOT / "src" / "translations"
SOURCES = ROOT / "scripts" / "translation-sources.json"
BUILT_IN_MODEL = "claude-sonnet-5-6"  # few strings, seen by most people
CLI_WORKERS = 6
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

LANGUAGES = {
    "es": "Spanish",
    "zh-CN": "Simplified Chinese",
    "ar": "Arabic",
    "hi": "Hindi",
    "bn": "Bengali",
    "pt": "Portuguese",
    "ru": "Russian",
    "ja": "Japanese",
    "it": "Italian",
    "de": "German",
    "fr": "French",
}

SYSTEM = """You translate user interface strings for Ascendara, a desktop game library and launcher app.

Rules:
- Translate each string's "text" into {language}, in a natural, concise UI tone, the way a native speaker would write it in an app. Do not translate word by word.
- Use the key to tell what a string is. Short verb phrases on buttons and labels ("Search games") are actions.
- Keep every {{{{placeholder}}}} exactly as written, untranslated (e.g. {{{{count}}}}, {{{{name}}}}).
- Keep HTML tags, markdown, URLs, and line breaks exactly as written.
- Do not translate product and brand names: Ascendara, Ascend, Steam, Steam Deck, Xbox, Windows, Linux, macOS, Wine, Proton, Discord, NVIDIA, AMD, DirectX, VODKA, and similar names.
- Keep common technical terms (DLL, CPU, GPU, FPS, AVX2) as-is.
- The "key" field is context only (where the string appears); never translate or return it.
- Return one entry per input id, with the same id."""

SCHEMA = {
    "type": "object",
    "properties": {
        "translations": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"id": {"type": "integer"}, "text": {"type": "string"}},
                "required": ["id", "text"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["translations"],
    "additionalProperties": False,
}

TOKEN_RE = re.compile(r"\{\{[^}]+\}\}|</?[a-zA-Z][^>]*>")


def flatten(obj, prefix=""):
    out = {}
    for key, value in obj.items():
        path = f"{prefix}{key}"
        if isinstance(value, dict):
            out.update(flatten(value, path + "."))
        else:
            out[path] = value
    return out


def set_path(obj, path, value):
    parts = path.split(".")
    for part in parts[:-1]:
        obj = obj.setdefault(part, {})
    obj[parts[-1]] = value


def ordered_like(template, data):
    """Return data with keys in template's order; keys only in data go last."""
    out = {}
    for key, value in template.items():
        if key in data:
            out[key] = ordered_like(value, data[key]) if isinstance(value, dict) and isinstance(data[key], dict) else data[key]
    for key, value in data.items():
        if key not in out:
            out[key] = value
    return out


def tokens_match(source, translated):
    return sorted(TOKEN_RE.findall(source)) == sorted(TOKEN_RE.findall(translated))


def match_spacing(source, translated):
    """Give the translation the source's leading and trailing whitespace."""
    text = translated.strip()
    if not text:
        return ""
    return source[: len(source) - len(source.lstrip())] + text + source[len(source.rstrip()) :]


def request_params(language, items):
    payload = [{"id": i, "key": key, "text": text} for i, (key, text) in enumerate(items)]
    return {
        "model": MODEL,
        "max_tokens": 16000,
        "system": SYSTEM.format(language=language),
        "output_config": {"effort": "low", "format": {"type": "json_schema", "schema": SCHEMA}},
        "messages": [{"role": "user", "content": json.dumps(payload, ensure_ascii=False)}],
    }


def parse_response(response, items):
    if response.stop_reason != "end_turn":
        raise RuntimeError(f"stopped with {response.stop_reason}")
    text = next(b.text for b in response.content if b.type == "text")
    results = {}
    for entry in json.loads(text)["translations"]:
        i = entry["id"]
        if 0 <= i < len(items):
            key, source = items[i]
            results[key] = match_spacing(source, entry["text"])
    return results


def tidy(source, text):
    """Undo small formatting slips models make."""
    text = re.sub(r"<\s*(/?)\s*([a-zA-Z][\w-]*)\s*>", r"<\1\2>", text)
    text = re.sub(r"\{\{\s*([^{}]+?)\s*\}\}", r"{{\1}}", text)
    if "%%" not in source:
        text = re.sub(r"%{2,}", "%", text)
    return match_spacing(source, text)


def looks_right(source, text):
    """Stricter than tokens_match: also catches lost links and runaway output."""
    def extras(value):
        return Counter(re.findall(r"https?://[^\s<>\"']+|\n", value))

    return (
        bool(text)
        and tokens_match(source, text)
        and extras(source) == extras(text)
        and len(text) <= 4 * len(source) + 40
    )


# Letters that can appear in any language.
SHARED_SCRIPTS = {"LATIN", "MODIFIER", "MICRO", "FEMININE", "MASCULINE", "FULLWIDTH", "SUPERSCRIPT"}


def scripts_in(text):
    return {unicodedata.name(c, "?").split()[0] for c in text if c.isalpha()} - SHARED_SCRIPTS


def drop_wrong_alphabet(entries):
    """Drop strings with letters from an alphabet the language does not use.

    Models sometimes slip a Russian or Thai word into another language. The
    language's own alphabet is the one found in most of its strings.
    """
    counts = Counter(script for _, text in entries.values() for script in scripts_in(text))
    main, uses = counts.most_common(1)[0] if counts else ("", 0)
    allowed = {main} if uses > len(entries) / 3 else set()
    return {k: v for k, v in entries.items() if not scripts_in(v[1]) - scripts_in(v[0]) - allowed}


def ask_cli(language, items, model=MODEL):
    """Translate [[key, text], ...] with the `claude` command; returns what passes the checks."""
    program = shutil.which("claude")
    if not program:
        raise RuntimeError("the `claude` command was not found")
    params = request_params(language, items)
    result = subprocess.run(
        [program, "-p", "--model", model, "--effort", "low", "--tools", "", "--strict-mcp-config",
         "--setting-sources", "", "--no-session-persistence", "--output-format", "json",
         "--system-prompt", params["system"], "--json-schema", json.dumps(SCHEMA)],
        input=params["messages"][0]["content"], capture_output=True, encoding="utf-8",
        timeout=600, cwd=tempfile.gettempdir(), creationflags=NO_WINDOW,
    )
    try:
        reply = json.loads(result.stdout)
    except ValueError:
        raise RuntimeError((result.stderr or result.stdout or "no output").strip()[:300]) from None
    if reply.get("is_error") or not reply.get("structured_output"):
        raise RuntimeError(str(reply.get("result") or reply.get("subtype"))[:300])
    good = {}
    for entry in reply["structured_output"]["translations"]:
        if 0 <= entry["id"] < len(items):
            key, source = items[entry["id"]]
            text = tidy(source, entry["text"])
            if looks_right(source, text):
                good[key] = [source, text]
    return good


def run_cli(work, save, model=MODEL):
    """Translate {code: [name, [[key, text], ...]]}, calling save(code, entries) per group.

    save returns the keys it accepted. Whatever fails is retried twice in smaller
    groups. Returns {code: [key, ...]} for strings that still have no translation.
    """
    left = {code: items for code, (_, items) in work.items() if items}
    errors = 0
    for size in (BATCH_SIZE, 10, 1):
        groups = [(c, items[i : i + size]) for c, items in left.items() for i in range(0, len(items), size)]
        if not groups:
            break
        print(f"  {sum(len(g) for _, g in groups):,} strings in {len(groups):,} requests", flush=True)
        accepted = {code: set() for code in left}
        with ThreadPoolExecutor(CLI_WORKERS) as pool:
            jobs = {pool.submit(ask_cli, work[c][0], group, model): c for c, group in groups}
            for count, job in enumerate(as_completed(jobs), 1):
                try:
                    accepted[jobs[job]] |= set(save(jobs[job], job.result()))
                    errors = 0
                except (RuntimeError, ValueError, KeyError, subprocess.SubprocessError) as error:
                    errors += 1
                    print(f"  - {jobs[job]}: {error}", flush=True)
                    if errors >= 5:  # most likely a usage limit; what is done is saved
                        pool.shutdown(cancel_futures=True)
                        sys.exit("Stopped after repeated errors. Run again later to continue.")
                if count % 50 == 0:
                    print(f"  {count:,}/{len(groups):,}", flush=True)
        left = {c: [i for i in items if i[0] not in accepted[c]] for c, items in left.items()}
    return {code: [key for key, _ in items] for code, items in left.items() if items}


def fingerprint(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:8]


def read_english():
    data = json.loads((TRANSLATIONS / "en.json").read_text(encoding="utf-8"))
    return data, {k: v for k, v in flatten(data).items() if isinstance(v, str) and v.strip()}


def outdated(en_flat):
    """Keys whose English text changed after they were translated."""
    sources = json.loads(SOURCES.read_text(encoding="utf-8")) if SOURCES.exists() else {}
    return {k for k, text in en_flat.items() if k in sources and sources[k] != fingerprint(text)}


def missing_strings(data, en_flat, changed):
    current = flatten(data)
    return [[k, text] for k, text in en_flat.items() if k in changed or not str(current.get(k, "")).strip("- ")]


def remove_keys(data, keys, prefix=""):
    out = {}
    for key, value in data.items():
        path = f"{prefix}{key}"
        if isinstance(value, dict):
            value = remove_keys(value, keys, path + ".")
            if value:
                out[key] = value
        elif path not in keys:
            out[key] = value
    return out


def translate_built_in(codes, dry_run=False):
    """Bring the built-in files up to date; returns {code: [key, ...]} still missing."""
    en_data, en_flat = read_english()
    changed = outdated(en_flat)
    files, work = {}, {}
    for code in codes:
        path = TRANSLATIONS / f"{code}.json"
        files[code] = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        work[code] = [LANGUAGES[code], missing_strings(files[code], en_flat, changed)]
        if dry_run or work[code][1]:
            print(f"{code:6} {len(work[code][1])} missing or outdated")
    if dry_run:
        return {code: [k for k, _ in items] for code, (_, items) in work.items() if items}

    files = {code: remove_keys(data, changed) for code, data in files.items()}

    def save(code, entries):
        if code != "ja":  # Japanese mixes three alphabets
            known = {k: [en_flat[k], v] for k, v in flatten(files[code]).items() if k in en_flat}
            entries = {k: v for k, v in entries.items() if k in drop_wrong_alphabet({**known, **entries})}
        for key, (_, text) in entries.items():
            set_path(files[code], key, text)
        return entries

    try:
        return run_cli(work, save, BUILT_IN_MODEL)
    finally:  # keep what is done, also when stopped part-way
        for code, data in files.items():
            text = json.dumps(ordered_like(en_data, data), ensure_ascii=False, separators=(",", ":"))
            (TRANSLATIONS / f"{code}.json").write_text(text, encoding="utf-8", newline="\n")
        # Old wording is now gone from these files, but only a run over every
        # language proves that it is gone from all of them.
        if set(codes) == set(LANGUAGES):
            lines = ",\n".join(f"{json.dumps(k)}:{json.dumps(fingerprint(v))}" for k, v in sorted(en_flat.items()))
            SOURCES.write_text("{\n" + lines + "\n}\n", encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("languages", nargs="*", help=f"language codes (default: all of {', '.join(LANGUAGES)})")
    parser.add_argument("--dry-run", action="store_true", help="only report missing strings")
    args = parser.parse_args()
    sys.stdout.reconfigure(errors="replace")
    unknown = [c for c in args.languages if c not in LANGUAGES]
    if unknown:
        sys.exit(f"Unknown language code(s): {', '.join(unknown)}")
    failed = translate_built_in(args.languages or list(LANGUAGES), args.dry_run)
    if failed and not args.dry_run:
        for code, keys in failed.items():
            print(f"{code}: {len(keys)} left in English: {', '.join(keys[:10])}")
    sys.exit(1 if failed and not args.dry_run else 0)


if __name__ == "__main__":
    main()
