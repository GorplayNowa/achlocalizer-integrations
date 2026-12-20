# AchLocalizer Integrations

Интеграции, которые показывают переводы достижений из общего каталога
[achlocalizer-catalog](https://github.com/GorplayNowa/achlocalizer-catalog) (Pages: <https://gorplaynowa.github.io/achlocalizer-catalog/v2/index.json>) прямо
в интерфейсе, не изменяя файлы Steam.

**Скачать:** [GitHub Releases](https://github.com/GorplayNowa/achlocalizer-integrations/releases) — архивы расширения Chrome/Edge, Firefox и плагина Millennium. Основное приложение: [achlocalizer](https://github.com/GorplayNowa/achlocalizer/releases).

```
extension/            расширение браузера (Manifest V3: Chrome, Edge, Firefox)
millennium/           плагин Millennium для десктопного клиента Steam (прототип, Starlight)
shared/               общие типы и клиент каталога (по мере необходимости)
```

## Расширение браузера

См. [extension/README.md](extension/README.md). Кратко:

- страницы `steamcommunity.com/achievements/<appid>`, `/stats/<appid>`, `/profiles/<id>/achievements/<appid>`, `/id/<name>/achievements/<appid>`;
- перевод привязан к конкретной строке достижения (DOM-row) и `api_name` из SSR-данных; одинаковые английские названия разрешаются по описанию/иконке, неоднозначные строки пропускаются;
- каталог v2 с профилями команд, проверка Ed25519-подписи официального каталога, SHA-256 и кэш;
- настройки языка, команды по умолчанию и адреса каталога; выбор команды на странице достижений; пункт «Оригинал» для отключения перевода; После установки/обновления расширения перезагрузите расширение и страницу достижений (F5).
- **Совместимость:** каталог `achlocalizer-catalog` v2, движок AchLocalizer 1.0+, расширение 0.1.1, Chrome/Edge 111+ / Vivaldi 8.3+ (MV3 `world: MAIN`), Firefox 128+; плагин Millennium проверен на 3.7.0 (Starlight, Millennium 3.4+).

## Плагин Millennium

См. [millennium/README.md](millennium/README.md). Backend на Lua хранит настройки и делает HTTP-запросы
к каталогу; frontend на TS/React загружает переводы и через Millennium hooking API оборачивает
объект схемы достижений Steam (`{appid, language, groups: [...]}`), подменяя названия/описания по
`api_name`. Сборка: `npm install && npm run build` в `millennium/` (Starlight). Проверки: Node-тест
`tests/catalog.test.mjs` и `tests/check_backend.py` (моки Lua + патч на реальном `chunk~*.js`).
В плагине: настройка «Команда по умолчанию», автоопределение установленного варианта
(`%LOCALAPPDATA%\AchLocalizer\installed.json`), кнопка выбора команды рядом с блоком «Достижения»
(только названия команд + «Оригинал») и живое переключение без перезагрузки UI.

## Формат каталога

Каталог v2 описан в репозитории каталога. Клиенты читают `index.json` с `profiles` и
`entries`; файлы переводов лежат в `teams/<profile_id>/games/<appid>.json`, профили —
`teams/<profile_id>/profile.json`. Приоритет выбора: выбор на странице игры → команда по
умолчанию → установленный вариант → первый профиль по `created_at`. В списке показываются
только названия команд и «Оригинал».
