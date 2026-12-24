`en.json` is the original language file, and the only one to edit by hand. The
other languages are translated from it with Claude. After adding or changing
English text, bring every language up to date with:

```bash
python scripts/sync_languages.py
```

It translates only strings that are new or whose English text changed.
`scripts/translation-sources.json` records which English text was translated.

Built-in translated languages:

- Spanish (es)
- Chinese (Simplified) (zh-CN)
- Arabic (ar)
- Hindi (hi)
- Bengali (bn)
- Portuguese (pt)
- Russian (ru)
- Japanese (ja)
- Italian (it)
- German (de)
- French (fr)

Ascendara also supports about 90 extra languages. These are not included by
default. When you select one in the app, Ascendara downloads the finished file
from the Ascendara API. Maintainers publish those files with
`python scripts/sync_languages.py --publish`:
https://ascendara.app/docs/binary-tool/language-translator

Since every translation is based on the English file, accuracy isn’t perfect.
And because translations are regenerated whenever new UI text is added, manual
fixes would get overwritten so patching individual translation issues is not possible.
If you still want to report something, you can always open an issue on GitHub: https://github.com/tagoWorks/ascendara
