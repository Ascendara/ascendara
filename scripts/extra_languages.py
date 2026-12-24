"""Translate the extra (downloadable) languages with Claude and publish them to the API.

The app downloads these files from /language/<code>, so nothing is translated on
the user's computer. Work is kept in .cache/extra-languages: only strings that are
new, or whose English text changed, are sent again. Strings that fail a check are
left out (the app shows English for them) and are retried by the next run.

To bring every language up to date at once, use scripts/sync_languages.py.

Usage:
    python scripts/extra_languages.py translate --cli       # use the `claude` command's login
    python scripts/extra_languages.py translate --dry-run   # count strings, no API calls
    python scripts/extra_languages.py translate ko          # one language first
    python scripts/extra_languages.py translate             # every extra language
    python scripts/extra_languages.py translate ko --local  # free, with a model on this PC
    python scripts/extra_languages.py publish --dry-run     # show what would be uploaded
    python scripts/extra_languages.py publish

`translate` alone needs `pip install anthropic` and an API key. It uses the Message Batches API (half price, usually done within an hour).
It is safe to stop: the next run picks the same batch up again.
`translate --local` uses a llama.cpp server instead of Claude. It saves after every
group of strings, so it is safe to stop too. Start the server first, for example:
    llama-server -m gemma-4-E4B.gguf --port 8099 -c 20480 -np 4 --jinja --reasoning-budget 0
`publish` needs ASCENDARA_API_SSH=user@host:/path/to/api and SSH access. It uploads
changed files first and raises the language version last, which tells apps to update.
Strings that only older app versions use are kept, so publishing is safe at any time.
"""

import argparse
import io
import json
import os
import re
import shlex
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import translate as base

WORK = base.ROOT / ".cache" / "extra-languages"
BATCH_FILE = WORK / "batch.json"
MIN_COVERAGE = 0.98
LOCAL_URL = "http://127.0.0.1:8099"
LOCAL_BATCH = 20
LOCAL_WORKERS = 4
LOCAL_RETRIES = 3
ENTRY = re.compile(r'^\s*"?([A-Za-z-]+)"?: \{ name: "([^"]+)"', re.M)


# More exact names for the model, matching how the app labels these languages.
PROMPT_NAMES = {
    "ku": "Kurdish (Kurmanji, Latin script)",
    "sr": "Serbian (Cyrillic script)",
    "zh-TW": "Traditional Chinese (Taiwan)",
}


def extra_languages():
    source = (base.ROOT / "src" / "lib" / "extraLanguages.js").read_text(encoding="utf-8")
    return {c: n for c, n in ENTRY.findall(source) if c not in base.LANGUAGES}


def read_json(path, default=None):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(temporary, path)


def english():
    return base.read_english()


def load_language(code):
    """Saved entries as {key: [english, translated]}."""
    return read_json(WORK / f"{code}.json", {})


def current_entries(saved, en_flat):
    return base.drop_wrong_alphabet(
        {k: saved[k] for k, text in en_flat.items() if k in saved and saved[k][0] == text}
    )


def build_requests(languages, en_flat):
    """Return (API requests, {custom_id: [code, [[key, text], ...]]})."""
    requests, jobs = [], {}
    for code, name in languages.items():
        done = current_entries(load_language(code), en_flat)
        missing = [[k, text] for k, text in en_flat.items() if k not in done]
        for start in range(0, len(missing), base.BATCH_SIZE):
            items = missing[start : start + base.BATCH_SIZE]
            custom_id = f"{code}_{start}"
            requests.append({"custom_id": custom_id, "params": base.request_params(PROMPT_NAMES.get(code, name), items)})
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
        kept = base.drop_wrong_alphabet(entries)
        problems += [f"{code} {key}: letters from another alphabet" for key in entries.keys() - kept.keys()]
        write_json(WORK / f"{code}.json", kept)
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

    if args.local:
        return translate_local(args.local.rstrip("/"), languages, en_flat)

    if args.cli:
        return 1 if translate_cli(languages, en_flat) else 0

    if base.anthropic is None:
        sys.exit("Run `pip install anthropic`, or use --cli")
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


def translate_cli(languages, en_flat):
    """Translate with the `claude` command; returns {code: [key, ...]} left in English."""
    saved = {code: current_entries(load_language(code), en_flat) for code in languages}
    work = {
        code: [PROMPT_NAMES.get(code, name), [[k, t] for k, t in en_flat.items() if k not in saved[code]]]
        for code, name in languages.items()
    }

    def save(code, entries):
        saved[code] = base.drop_wrong_alphabet({**saved[code], **entries})
        write_json(WORK / f"{code}.json", saved[code])
        return entries.keys() & saved[code].keys()

    return base.run_cli(work, save)


def ask_local(url, language, items, temperature=0.2):
    """Translate [[key, text], ...]; returns only the strings that pass the checks."""
    params = base.request_params(language, items)
    body = {
        "messages": [{"role": "system", "content": params["system"]}, *params["messages"]],
        "temperature": temperature,
        "max_tokens": 3000,
        "chat_template_kwargs": {"enable_thinking": False},
        "response_format": {
            "type": "json_schema",
            "json_schema": {"name": "translations", "schema": base.SCHEMA},
        },
    }
    request = urllib.request.Request(
        f"{url}/v1/chat/completions", json.dumps(body).encode(), {"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=600) as response:
        reply = json.load(response)["choices"][0]["message"]["content"]
    try:
        entries = json.loads(reply)["translations"]
    except (ValueError, KeyError):  # cut off part-way; the caller retries
        return {}
    good = {}
    for entry in entries:
        if 0 <= entry["id"] < len(items):
            key, source = items[entry["id"]]
            text = base.tidy(source, entry["text"])
            if base.looks_right(source, text):
                good[key] = [source, text]
    return good


def translate_local(url, languages, en_flat):
    failed = 0
    for code, name in languages.items():
        started = time.time()
        saved = current_entries(load_language(code), en_flat)
        missing = [[k, text] for k, text in en_flat.items() if k not in saved]
        for attempt in range(1 + LOCAL_RETRIES):
            size = LOCAL_BATCH if attempt == 0 else 1
            groups = [missing[i : i + size] for i in range(0, len(missing), size)]
            with ThreadPoolExecutor(LOCAL_WORKERS) as pool:
                jobs = [pool.submit(ask_local, url, PROMPT_NAMES.get(code, name), g, 0.2 + 0.2 * attempt) for g in groups]
                try:
                    for count, job in enumerate(as_completed(jobs), 1):
                        saved.update(job.result())
                        if count % 5 == 0 or count == len(jobs):
                            write_json(WORK / f"{code}.json", saved)
                        if count % 50 == 0:
                            print(f"  {time.strftime('%H:%M:%S')} {code} {len(saved)}/{len(en_flat)}", flush=True)
                except BaseException:
                    pool.shutdown(cancel_futures=True)
                    raise
            saved = base.drop_wrong_alphabet(saved)
            write_json(WORK / f"{code}.json", saved)
            missing = [item for item in missing if item[0] not in saved]
        failed += len(missing)
        minutes = (time.time() - started) / 60
        print(f"{code:6} {len(saved)}/{len(en_flat)} translated in {minutes:.0f} min", flush=True)
        for key, _ in missing[:10]:
            print(f"  - {key}: left in English", flush=True)
    return 1 if failed else 0


def ssh(host, command, **kwargs):
    return subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, command],
        check=True, timeout=180, creationflags=base.NO_WINDOW, **kwargs
    )


def fetch_live(host, root):
    """Return the published files as {code: data}; English is "en"."""
    command = f"cd {shlex.quote(root)}/translations && mkdir -p extra && tar -czf - en.json extra"
    archive = ssh(host, command, stdout=subprocess.PIPE).stdout
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        return {
            Path(member.name).stem: json.load(tar.extractfile(member))
            for member in tar.getmembers()
            if member.isfile() and member.name.endswith(".json")
        }


def keep_retired(data, live, en_flat):
    """Add published strings that en.json no longer has; older app versions still use them."""
    flat = base.flatten(data)
    groups = {key.rsplit(".", n)[0] for key in en_flat for n in range(1, key.count(".") + 1)}
    for key, text in base.flatten(live).items():
        parents = {key.rsplit(".", n)[0] for n in range(1, key.count(".") + 1)}
        if key not in en_flat and key not in flat and key not in groups and not parents & en_flat.keys():
            base.set_path(data, key, text)
    return data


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
    host, _, root = os.environ.get("ASCENDARA_API_SSH", "").partition(":")
    if not host or not root:
        sys.exit("Set ASCENDARA_API_SSH=user@host:/path/to/api")

    live = fetch_live(host, root)
    files = {c: keep_retired(d, live.get(c, {}), en_flat) for c, d in {**ready, "en": en_data}.items()}
    files = {c: d for c, d in files.items() if d != live.get(c)}
    if not files:
        print("The published languages are already up to date.")
        return 0
    print(f"{len(files)} changed: {', '.join(files)}")
    if args.dry_run:
        return 0

    with tempfile.TemporaryDirectory() as folder:
        archive = Path(folder) / "languages.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            for code, data in files.items():
                file = Path(folder) / f"{code}.json"
                write_json(file, data)
                tar.add(file, arcname=file.name if code == "en" else f"extra/{file.name}")
        # Unpack beside the live files, then rename, so no request sees half a file.
        # The version is raised last: apps never see it before the files are in place.
        script = f"""set -e
cd {shlex.quote(root)}/translations
rm -rf .incoming && mkdir -p .incoming/extra extra
tar -xzf - -C .incoming --no-same-owner
if [ -f .incoming/en.json ]; then cp -p en.json en.json.bak; mv -f .incoming/en.json en.json; fi
find .incoming/extra -name '*.json' -exec mv -f {{}} extra/ \\;
rm -rf .incoming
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
    parser.add_argument("--cli", action="store_true", help="translate with the `claude` command's login")
    parser.add_argument("--local", nargs="?", const=LOCAL_URL, metavar="URL",
                        help=f"translate with a llama.cpp server (default {LOCAL_URL})")
    args = parser.parse_args()
    sys.stdout.reconfigure(errors="replace")
    available = extra_languages()
    unknown = [c for c in args.languages if c not in available]
    if unknown:
        sys.exit(f"Unknown extra language code(s): {', '.join(unknown)}")
    languages = {c: available[c] for c in args.languages} if args.languages else available
    return (translate if args.action == "translate" else publish)(args, languages)


if __name__ == "__main__":
    sys.exit(main())
