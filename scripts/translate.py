"""Fill missing UI strings in src/translations/*.json from en.json using Claude Haiku.

Only keys that are missing (or empty) in a language file are sent. Results are
checked for matching {{placeholders}} and HTML tags; a string that fails the
check is left out so the next run retries it. Nothing is ever written as "--".

Usage:
    pip install anthropic
    python scripts/translate.py                  # all languages
    python scripts/translate.py es de            # only these
    python scripts/translate.py --dry-run        # show what is missing, no API calls

Credentials come from ANTHROPIC_API_KEY or an `ant auth login` profile.
"""

import argparse
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import anthropic

MODEL = "claude-haiku-5-5"
BATCH_SIZE = 60
ROOT = Path(__file__).resolve().parent.parent
TRANSLATIONS = ROOT / "src" / "translations"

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
- Translate each string's "text" into {language}, in a natural, concise UI tone.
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


def translate_batch(client, language, items):
    response = client.messages.create(**request_params(language, items))
    return parse_response(response, items), response.usage


def process_language(client, code, en_flat, en_data, dry_run):
    language = LANGUAGES[code]
    path = TRANSLATIONS / f"{code}.json"
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    current = flatten(data)

    missing = [
        (key, text)
        for key, text in en_flat.items()
        if isinstance(text, str) and text.strip() and not str(current.get(key, "")).strip("- ")
    ]
    if dry_run or not missing:
        return code, len(missing), 0, [], (0, 0)

    added, skipped = 0, []
    tokens_in = tokens_out = 0
    for start in range(0, len(missing), BATCH_SIZE):
        batch = missing[start : start + BATCH_SIZE]
        try:
            results, usage = translate_batch(client, language, batch)
        except (anthropic.APIError, RuntimeError, json.JSONDecodeError, StopIteration) as e:
            skipped.extend(f"{key} (batch failed: {e})" for key, _ in batch)
            continue
        tokens_in += usage.input_tokens
        tokens_out += usage.output_tokens
        for key, source in batch:
            translated = results.get(key, "")
            if not translated:
                skipped.append(f"{key} (no result)")
            elif not tokens_match(source, translated):
                skipped.append(f"{key} (placeholders/tags changed)")
            else:
                set_path(data, key, translated)
                added += 1

    if added:
        data = ordered_like(en_data, data)
        path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return code, len(missing), added, skipped, (tokens_in, tokens_out)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("languages", nargs="*", help=f"language codes (default: all of {', '.join(LANGUAGES)})")
    parser.add_argument("--dry-run", action="store_true", help="only report missing strings")
    args = parser.parse_args()

    codes = args.languages or list(LANGUAGES)
    unknown = [c for c in codes if c not in LANGUAGES]
    if unknown:
        sys.exit(f"Unknown language code(s): {', '.join(unknown)}")

    en_data = json.loads((TRANSLATIONS / "en.json").read_text(encoding="utf-8"))
    en_flat = flatten(en_data)
    client = None if args.dry_run else anthropic.Anthropic()

    total_in = total_out = 0
    failed = False
    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = [pool.submit(process_language, client, c, en_flat, en_data, args.dry_run) for c in codes]
        for future in as_completed(futures):
            code, missing, added, skipped, (t_in, t_out) = future.result()
            total_in += t_in
            total_out += t_out
            if args.dry_run:
                print(f"{code:6} {missing} missing")
                continue
            print(f"{code:6} {added}/{missing} translated" + (f", {len(skipped)} skipped" if skipped else ""))
            for line in skipped[:10]:
                print(f"         - {line}")
            if len(skipped) > 10:
                print(f"         ... and {len(skipped) - 10} more")
            failed = failed or bool(skipped)

    if not args.dry_run:
        cost = total_in / 1e6 * 0.10 + total_out / 1e6 * 0.50
        print(f"\nTokens: {total_in:,} in / {total_out:,} out, about ${cost:.3f}")
        if failed:
            print("Some strings were skipped; run again to retry them.")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
