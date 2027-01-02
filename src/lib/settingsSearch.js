import {
  settingsLabelKeys,
  settingsPlatforms,
  settingsSearchData,
  settingsSectionCategories,
} from "./settingsSearchData";

// Lowercase and drop accents, so "telechargement" finds "Téléchargement"
const normalize = value =>
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

// The settings available here, labelled in the current language. `categories`
// are the visible Settings categories; `platform` is windows, linux or mac
export function buildSettingsIndex({ t, categories, platform }) {
  const categoriesById = new Map(categories.map(category => [category.id, category]));
  return settingsSearchData.flatMap(setting => {
    const category = categoriesById.get(settingsSectionCategories[setting.section]);
    const platforms = settingsPlatforms[setting.id];
    if (!category || (platforms && !platforms.includes(platform))) return [];

    const [titleKey, descriptionKey] = settingsLabelKeys[setting.id] || [];
    const title = titleKey ? t(titleKey) : setting.title;
    const description = descriptionKey ? t(descriptionKey) : setting.description;
    return [
      {
        id: setting.id,
        scrollTo: setting.scrollTo,
        category,
        title,
        description,
        titleText: normalize(title),
        // The English wording stays searchable in every language
        keywordText: normalize([setting.title, ...setting.keywords].join(" ")),
        otherText: normalize(
          [description, setting.description, category.title].join(" ")
        ),
      },
    ];
  });
}

// Every word has to match somewhere; matches in the title come first
export function searchSettings(index, query) {
  const phrase = normalize(query).trim();
  if (!phrase) return [];
  const words = phrase.split(/\s+/);

  return index
    .map(item => {
      let score = 0;
      for (const word of words) {
        if (item.titleText.includes(word)) score += 10;
        else if (item.keywordText.includes(word)) score += 4;
        else if (item.otherText.includes(word)) score += 1;
        else return null;
      }
      if (item.titleText.startsWith(phrase)) score += 20;
      else if (item.titleText.includes(phrase)) score += 10;
      return { item, score: score / words.length };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}
