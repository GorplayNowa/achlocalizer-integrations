# AchLocalizer Integrations release notes

## v0.1.1 — 2026-12-18

Исправления расширения:
- Добавлена поддержка страниц достижений в профилях Steam Community:
  `steamcommunity.com/id/<name>/achievements/<appid>` и
  `steamcommunity.com/profiles/<id>/achievements/<appid>` (раньше расширение
  срабатывало только на `/achievements/<appid>`, `/stats/*` и старых страницах статистики).
- Версия расширения 0.1.1.

## v0.1.0 — 2026-12-18

Первый публичный релиз интеграций.

### В составе
- **Browser extension** (Chrome/Edge, Firefox 128+): переводы достижений на страницах Steam Community
  (`/achievements/<appid>`, `/stats/<appid>`, профили). Привязка к конкретной строке DOM по `api_name`
  и описанию/иконке; одинаковые английские названия не конфликтуют; неоднозначные строки пропускаются.
  Проверка Ed25519-подписи официального каталога (`index.json.sig`) и SHA-256 переводов; кэш; настройки.
- **Millennium plugin** (Starlight, проверен на Millennium 3.7.0): Lua backend + TS/React frontend;
  хук парсеров `GetGameAchievements`, проверка подписи и SHA-256, fail-safe при изменении Steam UI.

### Установка
- Chrome/Edge: распакуйте `achlocalizer-extension-chrome-v0.1.0.zip` и загрузите как распакованное расширение.
- Firefox: `about:debugging` → временное дополнение → `manifest.json` из архива Firefox.
- Millennium: распакуйте `achlocalizer-millennium-v0.1.0.zip`, скопируйте
  `org.achlocalizer.steam-achievements.star` в `Steam\millennium\plugins\` и включите плагин.

### Совместимость и ограничения
- Формат каталога — `achlocalizer-catalog` v1; требуется AchLocalizer 1.0+.
- Официальный каталог: https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json
- Плагин патчит внутренние JS-файлы Steam и может потребовать обновления после крупных обновлений Steam;
  при несовпадении шаблона он безопасно не применяется. Внутриигровой оверлей Shift+Tab плагином не проверялся.
- Сборки не подписаны; проверяйте `SHA256SUMS.txt`.
