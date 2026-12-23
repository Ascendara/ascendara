"""Run with: python tests/test_extra_languages.py"""
import argparse
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace as NS
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import extra_languages as extra
import translate as base


def mark(text):
    """Stand-in translation: changes the words, trims the ends like a model may."""
    return "X" + text.strip()


def spaced(text):
    return re.sub(r"\S", lambda m: "X" + m.group(), text, count=1)


def reply(custom_id, params, change):
    items = json.loads(params["messages"][0]["content"])
    body = {"translations": [{"id": i["id"], "text": change(i["text"])} for i in items]}
    message = NS(stop_reason="end_turn", content=[NS(type="text", text=json.dumps(body))],
                 usage=NS(input_tokens=1, output_tokens=1))
    return NS(custom_id=custom_id, result=NS(type="succeeded", message=message))


class FakeClient:
    def __init__(self, change=mark):
        self.sent, self.change = [], change
        self.messages = NS(batches=self)

    def create(self, requests):
        self.sent = requests
        return NS(id="batch_1")

    def retrieve(self, _):
        return NS(processing_status="ended")

    def results(self, _):
        return [reply(r["custom_id"], r["params"], self.change) for r in self.sent]


class ExtraLanguages(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        for name, value in (("WORK", self.folder / "work"), ("BATCH_FILE", self.folder / "work/batch.json")):
            patch = mock.patch.object(extra, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def translate(self, client):
        with mock.patch.object(base.anthropic, "Anthropic", lambda: client), redirect_stdout(io.StringIO()):
            return extra.translate(argparse.Namespace(dry_run=False, local=None), {"ko": "Korean"})

    def test_language_list(self):
        languages = extra.extra_languages()
        self.assertIn("zh-TW", languages)
        self.assertFalse({"iw", "en", "es"} & set(languages))

    def test_translates_everything_then_only_changes(self):
        en_data, en_flat = extra.english()
        self.assertEqual(self.translate(FakeClient()), 0)
        built = extra.build_file(en_data, en_flat, extra.load_language("ko"))
        self.assertEqual({k: spaced(v) for k, v in en_flat.items()}, base.flatten(built))
        saved = extra.load_language("ko")
        key = next(iter(saved))
        saved[key][0] = "older English"
        extra.write_json(extra.WORK / "ko.json", saved)
        client = FakeClient()
        self.assertEqual(self.translate(client), 0)
        self.assertEqual(len(client.sent), 1)
        self.assertEqual(len(json.loads(client.sent[0]["params"]["messages"][0]["content"])), 1)

    def test_broken_placeholders_are_not_saved(self):
        self.assertEqual(self.translate(FakeClient(lambda text: text.replace("{{", "{"))), 1)
        self.assertFalse([k for k, (en, _) in extra.load_language("ko").items() if "{{" in en])

    def test_wrong_alphabet_is_dropped(self):
        entries = {str(i): ["Open", "Открыть"] for i in range(5)}
        entries.update(ok=["Use DLL", "DLL"], thai=["Hi", "สวัสดี"], same=["日本語 pack", "日本語 пакет"])
        self.assertEqual(set(entries) - set(extra.drop_wrong_alphabet(entries)), {"thai"})
        latin = {**{str(i): ["Open", "Öppna"] for i in range(9)}, "mixed": ["Colour", "Auraкleur"]}
        self.assertEqual(set(latin) - set(extra.drop_wrong_alphabet(latin)), {"mixed"})

    def test_local_repairs_retries_and_leaves_bad_strings_out(self):
        strings = {"tag": "Hi <strong>{{name}}</strong>", "percent": "{{n}}% done", "flaky": "Go {{x}}", "bad": "Stop {{y}}"}
        calls = []

        def urlopen(request, timeout):
            items = json.loads(json.loads(request.data)["messages"][1]["content"])
            calls.append(len(items))
            out = []
            for item in items:
                text = item["text"].replace("<strong>", "<strong >").replace("%", "%%")
                if item["key"] == "bad" or (item["key"] == "flaky" and len(items) > 1):
                    text = "lost it"
                out.append({"id": item["id"], "text": text})
            content = json.dumps({"translations": out})
            return io.BytesIO(json.dumps({"choices": [{"message": {"content": content}}]}).encode())

        with mock.patch.object(extra.urllib.request, "urlopen", urlopen), redirect_stdout(io.StringIO()):
            self.assertEqual(extra.translate_local("http://x", {"ko": "Korean"}, strings), 1)
        saved = extra.load_language("ko")
        self.assertEqual({k: v[1] for k, v in saved.items()}, {k: v for k, v in strings.items() if k != "bad"})
        self.assertEqual(calls, [4, 1, 1, 1, 1])

    def test_publish_uploads_files_and_raises_version(self):
        self.translate(FakeClient())
        live = self.folder / "api" / "translations"
        live.mkdir(parents=True)
        (live / "en.json").write_text('{"old":"1"}')
        (live / "LANG_VERSION.txt").write_text("44")
        bash = os.environ.get("TEST_BASH", "bash")

        def local(_host, script, stdin):
            script = script.replace("cd /api/", f"cd '{(self.folder / 'api').as_posix()}'/")
            subprocess.run([bash, "-c", script], stdin=stdin, check=True, capture_output=True)

        with mock.patch.object(extra, "ssh", local), redirect_stdout(io.StringIO()), \
                mock.patch.dict(os.environ, {"ASCENDARA_API_SSH": "user@host:/api"}):
            self.assertEqual(extra.publish(argparse.Namespace(dry_run=False), {"ko": "Korean", "sv": "Swedish"}), 0)
        self.assertEqual((live / "LANG_VERSION.txt").read_text(), "45")
        self.assertEqual([p.name for p in (live / "extra").iterdir()], ["ko.json"])
        self.assertEqual(json.loads((live / "en.json").read_text("utf-8")), extra.english()[0])
        self.assertTrue((live / "en.json.bak").exists())
        self.assertFalse((live / ".incoming").exists())


if __name__ == "__main__":
    unittest.main()
