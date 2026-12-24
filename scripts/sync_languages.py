"""Bring every language up to date with en.json: built-in and downloadable.

Only new strings and strings whose English text changed are translated, using the
`claude` command and its login. Safe to stop and run again.

Usage:
    python scripts/sync_languages.py --check     # report what is behind; exits 1 if anything is
    python scripts/sync_languages.py             # translate everything
    python scripts/sync_languages.py --publish   # ... and publish the downloadable languages
    python scripts/sync_languages.py --auto      # for a scheduled task: translate, commit, publish

`--auto` does nothing unless the development branch is checked out and
src/translations has no uncommitted changes, so it never touches work in progress.
It never pushes. Its log is .cache/extra-languages/sync.log.
Publishing needs ASCENDARA_API_SSH (see extra_languages.py).
"""

import argparse
import socket
import subprocess
import sys
import time

import extra_languages as extra
import translate as base

LOCK_PORT = 47291
FILES = ["src/translations", "scripts/translation-sources.json"]


def git(*args):
    return subprocess.run(
        ["git", *args], cwd=base.ROOT, check=True, capture_output=True, encoding="utf-8",
        creationflags=base.NO_WINDOW,
    ).stdout.strip()


def behind():
    """Return ({built-in code: count}, {extra code: count}) of strings to translate."""
    _, en_flat = base.read_english()
    changed = base.outdated(en_flat)
    built_in = {
        code: len(base.missing_strings(extra.read_json(base.TRANSLATIONS / f"{code}.json", {}), en_flat, changed))
        for code in base.LANGUAGES
    }
    extras = {
        code: len(en_flat) - len(extra.current_entries(extra.load_language(code), en_flat))
        for code in extra.extra_languages()
    }
    return built_in, extras


def sync(publish, commit):
    languages = extra.extra_languages()
    new = [code for code in languages if not extra.load_language(code)]
    if new:  # thousands of strings each, so never start that by accident
        sys.exit(f"Nothing saved for {', '.join(new)}. Run extra_languages.py translate --cli for them first.")
    print("Built-in languages", flush=True)
    failed = base.translate_built_in(list(base.LANGUAGES))
    if commit and git("status", "--porcelain", "--", *FILES):
        git("add", "--", *FILES)
        git("commit", "-m", "chore(i18n): sync translations", "--", *FILES)
        print("Committed the built-in languages")
    print("Downloadable languages", flush=True)
    failed.update(extra.translate_cli(languages, base.read_english()[1]))
    for code, keys in failed.items():
        print(f"  {code}: {len(keys)} left in English: {', '.join(keys[:5])}")
    if publish:
        return extra.publish(argparse.Namespace(dry_run=False), languages)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--publish", action="store_true")
    parser.add_argument("--auto", action="store_true")
    args = parser.parse_args()
    if sys.stdout:  # pythonw has none
        sys.stdout.reconfigure(errors="replace")

    if args.check:
        built_in, extras = behind()
        for name, counts in (("Built-in", built_in), ("Downloadable", extras)):
            late = {code: count for code, count in counts.items() if count}
            print(f"{name}: {sum(late.values()):,} strings behind in {len(late)} of {len(counts)} languages")
        return 1 if any(built_in.values()) or any(extras.values()) else 0

    if args.auto:
        extra.WORK.mkdir(parents=True, exist_ok=True)
        sys.stdout = sys.stderr = open(extra.WORK / "sync.log", "a", encoding="utf-8", buffering=1)
        print(f"\n== {time.strftime('%Y-%m-%d %H:%M')}")
    # Held until this process ends, even if it crashes: two runs would overwrite each other.
    lock = socket.socket()
    try:
        lock.bind(("127.0.0.1", LOCK_PORT))
    except OSError:
        sys.exit("Another sync is already running.")
    if args.auto:
        if git("branch", "--show-current") != "development" or git("status", "--porcelain", "--", *FILES):
            print("Skipped: not on development, or src/translations has uncommitted changes.")
            return 0
    return sync(args.publish or args.auto, args.auto)


if __name__ == "__main__":
    sys.exit(main())
