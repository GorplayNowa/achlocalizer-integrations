# AchLocalizer Integrations

Интеграции, которые показывают переводы достижений из общего каталога
[achlocalizer-catalog](https://github.com/GorplayNowa/achlocalizer-catalog) (Pages: <https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json>) прямо
в интерфейсе, не изменяя файлы Steam.

```
extension/            расширение браузера (Manifest V3: Chrome, Edge, Firefox)
millennium/           плагин Millennium для десктопного клиента Steam (прототип, Starlight)
shared/               общие типы и клиент каталога (по мере необходимости)
```

## Расширение браузера

См. [extension/README.md](extension/README.md). Кратко:

- страницы `steamcommunity.com/stats/<appid>` и `/profiles/<id>/stats/<appid>`;
- перевод по `api_name` из SSR-данных страницы;
- каталог с GitHub Pages, кэш и проверка SHA-256;
- настройки языка и адреса каталога.

## Плагин Millennium

См. [millennium/README.md](millennium/README.md). Backend на Lua хранит настройки и делает HTTP-запросы
к каталогу; frontend на TS/React загружает переводы и через Millennium hooking API оборачивает
объект схемы достижений Steam (`{appid, language, groups: [...]}`), подменяя названия/описания по
`api_name`. Сборка: `npm install && npm run build` в `millennium/` (Starlight). Проверки: Node-тест
`tests/catalog.test.mjs` и `tests/check_backend.py` (моки Lua + патч на реальном `chunk~*.js`).

## Формат каталога

Каталог v1 описан в репозитории каталога. Клиенты читают `index.json` и файлы
`games/<appid>/<language>.json`; в файлах только переводы по стабильным ID.
