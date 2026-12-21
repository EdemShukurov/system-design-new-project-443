# Сервис такси под нагрузкой

[![hexlet-check](https://github.com/EdemShukurov/system-design-new-project-443/actions/workflows/hexlet-check.yml/badge.svg)](https://github.com/EdemShukurov/system-design-new-project-443/actions)

Опишите границы и устройство готового сервиса такси, задайте измеримые
требования и проведите базовый замер. Затем ускорьте историю поездок
индексом и подтвердите эффект повторным опытом на тех же данных.

Учебный проект Хекслета: https://ru.hexlet.io/programs/system-design-new


## Стек

- Разное

## Установка

<!-- Опишите установку: клонирование, зависимости, переменные окружения -->

```bash
git clone https://github.com/EdemShukurov/system-design-new-project-443.git
cd system-design-new-project-443
```

## Использование

<!-- Добавьте примеры запуска и запись asciinema — именно это смотрит работодатель -->

### Пиковая нагрузка k6

Поднимите стенд и примените миграции и тестовые данные:

```bash
make up
```

Пиковый сценарий использует открытую модель k6 и поэтапно проходит прогрев, 20%, 50%, разгон до 100% и 15 минут на полном пике. Запуск длится около 32 минут; он создаёт поездки и обновляет координаты в тестовой базе.

```bash
make load-peak
```

Сводка k6 сохраняется в `reports/peak.json`. Чтобы выполнить отдельные повторы, назначьте имена отчётов:

```bash
make load-peak PEAK_NAME=peak-1
make load-peak PEAK_NAME=peak-2
make load-peak PEAK_NAME=peak-3
```

Профиль и критерии находятся в [`load/profile.json`](load/profile.json), сценарий — в [`load/peak.ts`](load/peak.ts), теория и ограничения вывода — в [`design/load-testing.md`](design/load-testing.md). После замеров остановите стенд:

```bash
make down
```

---

<details>
<summary>Автоматические тесты Хекслета</summary>

Тесты запускаются на каждый коммит. За запуск отвечает файл `.github/workflows/hexlet-check.yml` — не удаляйте и не переименовывайте ни его, ни репозиторий.

</details>

## О Хекслете

[Хекслет](https://ru.hexlet.io/) — школа программирования: авторские программы обучения с практикой, поддержкой наставников и реальными проектами, которые остаются в резюме. Этот репозиторий — один из таких проектов.
