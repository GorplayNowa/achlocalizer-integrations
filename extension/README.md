# AchLocalizer — расширение для браузера

Показывает переводы достижений Steam на страницах Steam Community
(`steamcommunity.com/achievements/<appid>`, `steamcommunity.com/stats/<appid>`,
`steamcommunity.com/id/<name>/achievements/<appid>`, `steamcommunity.com/profiles/<id>/achievements/<appid>`,
а также старые страницы `/profiles|id/.../stats/...`).
Расширение **не изменяет файлы Steam**, не требует офлайн-режима и работает при
обычном онлайн-запуске Steam.

## Как это работает

1. На странице достижений Steam Community данные для каждого достижения (`api_name`, название,
   описание) лежат в SSR-блоке `#valve-ssr-data`. Новые страницы `/achievements/<appid>` во время
   гидратации удаляют этот блок и переносят данные в `window.SSR`; `page-bridge.js` (content script
   в MAIN world) передаёт `window.SSR` изолированному `content.js` через DOM-событие.
2. Расширение загружает `index.json` общего каталога (с кэшем и проверкой SHA-256),
   находит перевод для App ID и выбранного языка.
3. Каждая строка достижения (row) в DOM привязывается к одному `api_name` по описанию и/или
   иконке (SSR `icon_achieved`/`icon_unachieved`). Заменяются только текстовые узлы внутри
   привязанной строки; одинаковые английские названия с разными переводами не конфликтуют.
   Если строка неоднозначна (совпали имя, описание и иконки у нескольких достижений),
   она не заменяется — в консоли фиксируется пропуск. Глобальной замены по тексту нет;
   `MutationObserver` обрабатывает повторный рендер React и SPA-навигацию.

## Установка (временная, для разработки)

Соберите копии под браузеры (Chrome/Edge — service worker, Firefox — event page):

```powershell
python extension/tools/build_targets.py
```

- **Chrome / Edge:** `chrome://extensions` → «Режим разработчика» → «Загрузить
  распакованное расширение» → папка `extension/dist/chrome/`. Живая проверка выполнена в
  Chromium-браузере (Edge/Chrome 159): страница Niko переведена полностью (7/7 достижений).
- **Firefox 128+:** `about:debugging#/runtime/this-firefox` → «Загрузить временное
  дополнение…» → `extension/dist/firefox/manifest.json` (MV3 `world: "MAIN"`).

Для быстрой отладки в Chrome можно загрузить и корневую папку `extension/`.

## Настройки

Кнопка на панели браузера (или «Параметры» расширения):

- включение/выключение;
- язык перевода (по умолчанию русский);
- адрес `index.json` каталога (по умолчанию
  `https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json`);
- частота обновления каталога;
- очистка кэша.

Для собственного зеркала каталога расширение запросит доступ к его домену.

## Тесты

```powershell
node extension/tests/core.test.cjs
```

## Отладка

Откройте страницу достижений с параметром `?achloc_debug=1` и смотрите консоль
браузера — расширение пишет `[AchLocalizer] …`.


## Живая проверка

2026-12-18, `https://steamcommunity.com/achievements/925950` (Here Comes Niko!), Edge/Chrome 159
headless с загруженным распакованным расширением и локальным каталогом: переведены все 7 достижений
(14 строк), `[AchLocalizer] перевод 925950 (russian): строк в карте 14, достижений совпало 7 из 7`.
Скриншот: [docs/live-steam-community-ru.png](docs/live-steam-community-ru.png).
