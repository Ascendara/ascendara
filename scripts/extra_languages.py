"""Translate the extra (downloadable) languages with Claude and publish them to the API.

The app downloads these files from /language/<code>, so nothing is translated on
the user's computer. Work is kept in .cache/extra-languages: only strings that are
new, or whose English text changed, are sent again. Strings that fail a check are
left out (the app shows English for them) and are retried by the next run.

Usage:
    pip install anthropic
    python scripts/extra_languages.py translate --dry-run   # count strings, no API calls
    python scripts/extra_languages.py translate ko          # one language first
    python scripts/extra_languages.py translate             # every extra language
    python scripts/extra_languages.py publish --dry-run     # show what would be uploaded
    python scripts/extra_languages.py publish

`translate` uses the Message Batches API (half price, usually done within an hour).
It is safe to stop: the next run picks the same batch up again.
`publish` needs ASCENDARA_API_SSH=user@host:/path/to/api and SSH access. It uploads
the files first and raises the language version last, which tells apps to update.
"""

import argparse
import json
import os
import re
import shlex
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path

import translate as base

WORK = base.ROOT / ".cache" / "extra-languages"
BATCH_FILE = WORK / "batch.json"
MIN_COVERAGE = 0.98
ENTRY = re.compile(r'^\s*"?([A-Za-z-]+)"?: \{ name: "([^"]+)"', re.M)


def extra_languages():
    source = (base.ROOT / "src" / "lib" / "extraLanguages.js").read_text(encoding="utf-8")
    # "iw" is the old code for Hebrew; the app only offers "he".
    return {c: n for c, n in ENTRY.findall(source) if c not in base.LANGUAGES and c != "iw"}


def read_json(path, default=None):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(temporary, path)


def english():
    data = read_json(base.TRANSLATIONS / "en.json")
    return data, {k: v for k, v in base.flatten(data).items() if isinstance(v, str) and v.strip()}


def load_language(code):
    """Saved entries as {key: [english, translated]}."""
    return read_json(WORK / f"{code}.json", {})


def current_entries(saved, en_flat):
    return {k: saved[k] for k, text in en_flat.items() if k in saved and saved[k][0] == text}


def build_requests(languages, en_flat):
    """Return (API requests, {custom_id: [code, [[key, text], ...]]})."""
    requests, jobs = [], {}
    for code, name in languages.items():
        done = current_entries(load_language(code), en_flat)
        missing = [[k, text] for k, text in en_flat.items() if k not in done]
        for start in range(0, len(missing), base.BATCH_SIZE):
            items = missing[start : start + base.BATCH_SIZE]
            custom_id = f"{code}_{start}"
            requests.append({"custom_id": custom_id, "params": base.request_params(name, items)})
            jobs[custom_id] = [code, items]
    return requests, jobs


def apply_results(jobs, results, en_flat):
    """Save every valid translation; return ({code: count}, problems, (tokens in, out))."""
    saved, added, problems = {}, {}, []
    tokens_in = tokens_out = 0
    for entry in results:
        code, items = jobs[entry.custom_id]
        if entry.result.type != "succeeded":
            problems.append(f"{entry.custom_id}: {entry.result.type}")
            continue
        message = entry.result.message
        tokens_in += message.usage.input_tokens
        tokens_out += message.usage.output_tokens
        try:
            translated = base.parse_response(message, items)
        except (RuntimeError, ValueError, KeyError, StopIteration) as error:
            problems.append(f"{entry.custom_id}: {error!r}")
            continue
        if code not in saved:
            saved[code] = current_entries(load_language(code), en_flat)
        for key, source in items:
            text = translated.get(key, "")
            if text and base.tokens_match(source, text):
                saved[code][key] = [source, text]
                added[code] = added.get(code, 0) + 1
            else:
                problems.append(f"{code} {key}: missing or changed placeholders")
    for code, entries in saved.items():
        write_json(WORK / f"{code}.json", entries)
    return added, problems, (tokens_in, tokens_out)


def build_file(en_data, en_flat, entries):
    data = {}
    for key, (_, text) in entries.items():
        base.set_path(data, key, text)
    return base.ordered_like(en_data, data)


def translate(args, languages):
    _, en_flat = english()
    pending = read_json(BATCH_FILE)
    if args.dry_run:
        requests, jobs = build_requests(languages, en_flat)
        strings = sum(len(items) for _, items in jobs.values())
        print(f"{len(languages)} languages, {strings:,} strings to translate, {len(requests):,} requests")
        if pending:
            print(f"Batch {pending['id']} is unfinished; the next run collects it first.")
        return 0

    client = base.anthropic.Anthropic()
    if pending:
        print(f"Resuming batch {pending['id']}; run again afterwards for anything it did not cover.")
    else:
        requests, jobs = build_requests(languages, en_flat)
        if not requests:
            print("Everything is already translated.")
            return 0
        batch = client.messages.batches.create(requests=requests)
        pending = {"id": batch.id, "jobs": jobs}
        write_json(BATCH_FILE, pending)
        print(f"Submitted {len(requests):,} requests as {batch.id}")
    while True:
        batch = client.messages.batches.retrieve(pending["id"])
        if batch.processing_status == "ended":
            break
        print(f"  {time.strftime('%H:%M:%S')} {batch.processing_status}", flush=True)
        time.sleep(30)

    added, problems, (t_in, t_out) = apply_results(
        pending["jobs"], client.messages.batches.results(pending["id"]), en_flat
    )
    BATCH_FILE.unlink()
    for code, count in sorted(added.items()):
        print(f"{code:6} {count} translated")
    for line in problems[:20]:
        print(f"  - {line}")
    # Batch prices for Claude Haiku 5.5: $0.05 in, $0.25 out per million tokens.
    print(f"\nTokens: {t_in:,} in / {t_out:,} out, about ${t_in / 1e6 * 0.05 + t_out / 1e6 * 0.25:.2f}")
    if problems:
        print(f"{len(problems)} problem(s); run again to retry them.")
    return 1 if problems else 0


def ssh(host, command, **kwargs):
    return subprocess.run(
        ["ssh", "-o", "ConnectTimeout=15", host, command], check=True, timeout=180, **kwargs
    )


def publish(args, languages):
    en_data, en_flat = english()
    ready = {}
    for code in languages:
        entries = current_entries(load_language(code), en_flat)
        if len(entries) >= MIN_COVERAGE * len(en_flat):
            ready[code] = build_file(en_data, en_flat, entries)
        elif entries:
            print(f"Skipping {code}: only {len(entries)}/{len(en_flat)} strings are translated")
    if not ready:
        print("No finished languages to publish.")
        return 1
    print(f"Ready: {', '.join(ready)}")
    if args.dry_run:
        return 0
    host, _, root = os.environ.get("ASCENDARA_API_SSH", "").partition(":")
    if not host or not root:
        sys.exit("Set ASCENDARA_API_SSH=user@host:/path/to/api")

    with tempfile.TemporaryDirectory() as folder:
        archive = Path(folder) / "languages.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            for code, data in {**ready, "en": en_data}.items():
                file = Path(folder) / f"{code}.json"
                write_json(file, data)
                tar.add(file, arcname=file.name)
        # Unpack beside the live files, then rename, so no request sees half a file.
        # The version is raised last: apps never see it before the files are in place.
        script = f"""set -e
cd {shlex.quote(root)}/translations
rm -rf .incoming && mkdir -p .incoming extra
tar -xzf - -C .incoming --no-same-owner
cp -p en.json en.json.bak
mv -f .incoming/en.json en.json
mv -f .incoming/*.json extra/
rmdir .incoming
version=$(($(cat LANG_VERSION.txt) + 1))
printf %s "$version" > LANG_VERSION.txt.tmp && mv -f LANG_VERSION.txt.tmp LANG_VERSION.txt
echo "Published language version $version"
"""
        with archive.open("rb") as stream:
            ssh(host, script, stdin=stream)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=["translate", "publish"])
    parser.add_argument("languages", nargs="*", help="language codes (default: every extra language)")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    available = extra_languages()
    unknown = [c for c in args.languages if c not in available]
    if unknown:
        sys.exit(f"Unknown extra language code(s): {', '.join(unknown)}")
    languages = {c: available[c] for c in args.languages} if args.languages else available
    return (translate if args.action == "translate" else publish)(args, languages)


if __name__ == "__main__":
    sys.exit(main())
