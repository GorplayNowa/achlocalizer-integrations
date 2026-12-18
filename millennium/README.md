# AchLocalizer — плагин Millennium

Показывает переводы достижений из общего каталога AchLocalizer в **интерфейсе клиента
Steam** (страница достижений игры и другие места, использующие данные схемы). Плагин
**не изменяет `appcache\stats` и `loginusers.vdf`**, не требует автономного режима Steam
и работает при обычном онлайн-запуске.

Требуется установленный [Millennium](https://steambrew.app/) (Starlight-плагины,
`millennium.toml`) и Node.js/npm или Bun для сборки.

## Как это работает

1. **Backend (Lua, `backend/`)** — хранит настройки в конфиге Millennium (`enabled`,
   `language`, `catalogUrl`), отдаёт их фронтенду и предоставляет RPC `fetchText(url)`
   (HTTP-загрузка каталога через `http`-модуль Millennium, без CORS-ограничений).
2. **Frontend (TS/React, `frontend/`)** — при запуске читает настройки, загружает
   `index.json` каталога и файлы переводов выбранного языка (с проверкой SHA-256 через
   WebCrypto, если доступен), строит карту `app_id → api_name → {title, description}`.
3. **Хук парсера достижений Steam.** Backend возвращает `patches` для Millennium
   hooking API: объект схемы, который Steam строит в парсере `GetGameAchievements`
   (`{appid, language, groups: Object.values(...), schema_hash, schema_version}`),
   оборачивается вызовом `#{{self}}?.translateSteamSchema?.(appId, language, schema)`.
   Функция синхронно подменяет `name`/`description` у достижений (и `name` групп по
   ключу `__group__/<id>`) и возвращает исходный объект, если перевода нет.
4. Если Steam обновил UI и шаблон парсера изменился, патч просто не применяется —
   интерфейс Steam продолжает работать без перевода (fail-safe).

## Настройки

Страница плагина в Millennium Settings:

- включение/выключение;
- язык перевода (независимо от языка интерфейса Steam);
- адрес `index.json` каталога (по умолчанию
  `https://achlocalizer.github.io/achlocalizer-catalog/v1/index.json`);
- строка статуса (сколько переводов загружено / ошибка каталога).

Изменения языка или адреса каталога применяются после повторного открытия страницы
достижений (Steam кэширует разобранную схему).

## Сборка и установка

```powershell
cd achlocalizer-integrations/millennium
npm install
npm run build          # пакет плагина в файл dist/ (output_path = "dist" в millennium.toml)
```

Для автоматической установки в Millennium замените в `millennium.toml`:

```toml
[compiler]
output_path = "auto"
```

и выполните `npm run build` — Starlight сам установит плагин в Millennium; включите
**AchLocalizer — Steam Achievement Translations** в настройках Millennium. Для
разработки с горячей перезагрузкой: `npm run dev`.

## Проверки

```powershell
# логика каталога и подмены схемы (Node 24+, TypeScript через strip-types)
node --experimental-strip-types tests/catalog.test.mjs

# backend Lua с моками Millennium (нужен lupa: pip install lupa);
# при установленном Steam дополнительно проверяет патч на реальном chunk~*.js
python tests/check_backend.py
```

`check_backend.py` проверяет: значения конфига по умолчанию, `on_change` →
`reloadConfig`, контракт `fetchText`, а также что RE2-патч из `backend/main.lua`
находит именно основной объект схемы (`groups:Object.values(...)`), а не ранний
`return {groups: []}`, и что подстановка даёт синтаксически корректный JS.

## Ограничения

- **Зависимость от структуры Steam UI.** Патч нацелен на парсер `GetGameAchievements`
  в `chunk~*.js`; после обновления Steam шаблон может измениться. Плагин спроектирован
  так, чтобы в этом случае просто не переводить (исходный объект возвращается как есть).
- **Внутриигровой оверлей Shift+Tab** — отдельный процесс (`gameoverlayui.exe`);
  его поддержка плагином не проверялась. Для оверлея и игр, читающих схему
  `appcache\stats`, используйте файловый модуль + хранитель (`achloc auto-install` /
  `catalog-install`).
- **Кэш React Query.** Уже загруженная и закэшированная схема может оставаться на
  старом языке до перезахода на страницу достижений.
- Плагин не переводит официальные строки интерфейса Steam, названия самой игры и
  статистику — только названия/описания достижений и групп из каталога.
