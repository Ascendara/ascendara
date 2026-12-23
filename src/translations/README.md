`en.json` is the original language file. All other built-in languages
in Ascendara were generated from this file using Google Translate.
json-translator is used to mass-translate the English file into the
main languages listed below. You can check it out here:
https://github.com/mololab/json-translator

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
from the Ascendara API. Maintainers create and publish those files with
`scripts/extra_languages.py`, using Claude or a free model on their own PC
(`--local`). If a language has not been published yet, the app
falls back to translating it on your computer:
https://ascendara.app/docs/binary-tool/language-translator

Since every translation is based on the English file, accuracy isn’t perfect.
And because translations are regenerated whenever new UI text is added, manual
fixes would get overwritten so patching individual translation issues is not possible.
If you still want to report something, you can always open an issue on GitHub: https://github.com/tagoWorks/ascendara
