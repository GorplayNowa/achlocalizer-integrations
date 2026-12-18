# AchLocalizer — плагин Millennium

Показывает переводы достижений из общего каталога AchLocalizer в **интерфейсе клиента
Steam** (страница достижений игры и другие места, использующие данные схемы). Плагин
**не изменяет `appcache\stats` и `loginusers.vdf`**, не требует автономного режима Steam
и работает при обычном онлайн-запуске.

Требуется установленный [Millennium](https://steambrew.app/) 3.4+ (проверено на 3.7.0; Starlight-плагины,
`millennium.toml`) и Node.js 24/npm или Bun для сборки.

## Как это работает

1. **Backend (Lua, `backend/`)** — хранит настройки в конфиге Millennium (`enabled`,
   `language`, `catalogUrl`), отдаёт их фронтенду и предоставляет RPC `fetchText(url)`
   (HTTP-загрузка каталога через `http`-модуль Millennium, без CORS-ограничений).
2. **Frontend (TS/React, `frontend/`)** — при запуске читает настройки, загружает `index.json`
   каталога, подпись `index.json.sig` (Ed25519 через tweetnacl; обязательна для официального
   каталога `gorplaynowa.github.io`) и файлы переводов выбранного языка (с проверкой SHA-256 через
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
  `https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json`);
- строка статуса (сколько переводов загружено / ошибка каталога).

Изменения языка или адреса каталога применяются после повторного открытия страницы
достижений (Steam кэширует разобранную схему).

## Живая проверка (2026-12-18)

Плагин установлен в Millennium 3.7.0 (`output_path = "auto"` →
`Steam\millennium\plugins\org.achlocalizer.steam-achievements.star`, включён в
`config.json`) и проверен на живом клиенте Steam (запуск `steam.exe -dev`, управление через
CDP `http://127.0.0.1:8080`): в SharedJSContext загрузился `[AchLocalizer] Загружено переводов: 1
(russian)`, на странице Here Comes Niko! в библиотеке отобразились русские названия и описания.
В актуальном каталоге используются строки из файлов игры v1.1 («Безнадёжный романтик. — Найти всех
красивых лягушат.», «Затерянный в море. — Попробовать покинуть остров.»). Для проверки каталог
подавался локальным HTTP-сервером (`--catalog-url`/`catalogUrl` в конфиге плагина); после публикации
каталога на GitHub Pages используется публичный URL. После обновления каталога/плагина полностью
перезапустите Steam — плагин загружает каталог при старте.
Патч проверен на реальном `chunk~5ad53110ba.js`: оба парсера (`tkt` и `GZn`) обёрнуты, пропатченный
чанк проходит `node --check`.

## Сборка и установка

```powershell
cd achlocalizer-integrations/millennium
npm install
npm run build          # пакет плагина в файл dist/ (output_path = "dist" в millennium.toml)
```

В репозитории уже установлено `output_path = "auto"`: `npm run build` собирает и устанавливает
плагин в Millennium (`Steam\millennium\plugins\org.achlocalizer.steam-achievements.star`); при
необходимости локальной сборки без установки задайте `output_path = "dist"`. Включите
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

## Диагностика совместимости
- **После установки или обновления `.star` полностью перезапустите Steam.** Замена файла при
  запущенном клиенте может оставить карточку плагина со статусом «столкнулся с ошибками»;
  встроенная кнопка Reload в Millennium 3.7.0 при этом может возвращать `Function not found:
  Core_ReloadPlugin` (ошибка самого Millennium). После чистого перезапуска плагин запускается
  в статусе `running` без ошибок в логах (`Core_GetPluginBackendLogs`).
- Плагин патчит оба известных парсера `GetGameAchievements` (`tkt` и `GZn`) по RE2-шаблонам;
  при изменении Steam JS патч перестаёт совпадать и плагин остаётся отключённым для этого участка,
  не мешая клиенту (fail-safe, без повторных попыток).
- Если структура объекта схемы не соответствует ожидаемой (`groups` не массив, нет `appid`),
  `translateSteamSchema` возвращает исходный объект без изменений.
- Проверка версии клиента: в логе Millennium/консоли плагин пишет `AchLocalizer backend loaded,
  Millennium ...` и `[AchLocalizer] Загружено переводов: ...` или ошибку каталога/подписи;
  `tests/check_backend.py` проверяет наличие обоих патчей на реальном `chunk~*.js` (если Steam установлен).
- Сетевые ошибки каталога не ломают UI: переводы остаются пустыми или используется last-known-good
  в памяти; подпись обязательна для официального каталога.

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
