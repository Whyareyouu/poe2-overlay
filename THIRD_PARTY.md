# Источники и лицензии

- Английские идентификаторы Trade взяты из [Sidekick](https://github.com/Sidekick-Poe/Sidekick/tree/dec0a3a53fb91aba5a35e99f4fb8b2e4755c6a77/data/poe2/en) (MIT, licenses/Sidekick.LICENSE).
- Принципы поиска элементов интерфейса, геометрия, маски, шаблоны и эталоны взяты из [poe2pricer](https://github.com/saxe78/poe2pricer/tree/50bcf453437593559852b8c7d138438cb2745c80) и адаптированы для TypeScript. Использованы материалы Dev-Jahn/poe2-ritual-checker. Уведомления авторов находятся в licenses/poe2pricer.LICENSE и licenses/poe2pricer.NOTICES.md. Последний файл описывает исходный проект целиком.
- Для получения признаков из исходного каталога используется `node tools/catalog.cjs <путь-к-data-в-poe2pricer>`. Сравниваются уменьшенные изображения и обученные эталоны.
- Эталон заголовка [War Spoils](data/war-spoils.png) получен из предоставленного пользователем снимка английского клиента Path of Exile 2.
- Портреты и иллюстрации классов и восхождений, иконки экипировки и валюты в главном окне взяты из ресурсов Path of Exile 2 через [PoE2DB](https://poe2db.tw/us/). Иллюстрация побережья создана с помощью ImageGen.
- Названия, данные и элементы интерфейса Path of Exile 2 принадлежат Grinding Gear Games. Лицензии на программный код не передают права на игровые материалы.
- Для разбора описаний используется [poe-item-parser](https://github.com/Path-of-Tools/poe-item-parser) (ISC, Petter Kaspersen).
- В [каталоге крафта](tools/craft-catalog.md) используются [выгрузки RePoE для PoE 2](https://repoe-fork.github.io/poe2/). Код [экспортёра RePoE](https://github.com/repoe-fork/repoe) распространяется по MIT. Условия для выгруженных игровых данных отдельно указаны в [уведомлении RePoE](licenses/RePoE.LICENSE).
- Списки механик и наблюдаемые веса получены из публичных [таблиц модификаторов PoE2DB](https://poe2db.tw/us/Modifiers). У сайта есть [описание происхождения весов](https://poe2db.tw/us/weightings) и [условия использования материалов](https://poe2db.tw/us/General_disclaimer). Для материалов вики указана CC BY-NC-SA 3.0, если не оговорено иное. Перед публичным распространением набора требуется отдельно проверить применимые условия PoE2DB и Grinding Gear Games. Импортёр читает данные без исполнения скриптов сайта.
- Для проверки JSON используются [jsonc-parser](licenses/jsonc-parser.LICENSE) и [Zod](licenses/zod.LICENSE), обе библиотеки распространяются по MIT.
- Характеристики предметов рассчитывает [@poe2-toolkit/tooltip-core 0.8.0](https://www.npmjs.com/package/@poe2-toolkit/tooltip-core/v/0.8.0) ([MIT](licenses/poe2-toolkit.LICENSE)). Инструмент использует локальный каталог крафта.

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.
