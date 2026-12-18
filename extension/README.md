# AchLocalizer — расширение для браузера

Показывает переводы достижений Steam на страницах Steam Community
(`steamcommunity.com/stats/<appid>`, `steamcommunity.com/profiles/.../stats/<appid>`).
Расширение **не изменяет файлы Steam**, не требует офлайн-режима и работает при
обычном онлайн-запуске Steam.

## Как это работает

1. На странице достижений Steam Community встроенный SSR-блок `#valve-ssr-data`
   содержит для каждого достижения `api_name`, название и описание.
2. Расширение загружает `index.json` общего каталога (с кэшем и проверкой SHA-256),
   находит перевод для App ID и выбранного языка.
3. По `api_name` строится карта «оригинальная строка → перевод», и текстовые узлы
   страницы заменяются через `MutationObserver` (React-рендер и SPA-переходы
   учитываются). Оригинальные английские строки в каталоге не хранятся.

## Установка (временная, для разработки)

Соберите копии под браузеры (Chrome/Edge — service worker, Firefox — event page):

```powershell
python extension/tools/build_targets.py
```

- **Chrome / Edge:** `chrome://extensions` → «Режим разработчика» → «Загрузить
  распакованное расширение» → папка `extension/dist/chrome/`.
- **Firefox:** `about:debugging#/runtime/this-firefox` → «Загрузить временное
  дополнение…» → `extension/dist/firefox/manifest.json`.

Для быстрой отладки в Chrome можно загрузить и корневую папку `extension/`.

## Настройки

Кнопка на панели браузера (или «Параметры» расширения):

- включение/выключение;
- язык перевода (по умолчанию русский);
- адрес `index.json` каталога (по умолчанию
  `https://achlocalizer.github.io/achlocalizer-catalog/v1/index.json`);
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
