# Управление перегрузкой — конспект разбора

> Материал основан на уроке Hexlet «Монолитное приложение → Управление перегрузкой» и нашем разборе самостоятельной работы. Числа из задания — **условная учебная модель**, а не измерения реального сервиса такси. Дополнительный пример на C# с `Channel<T>` — практическая реализация, добавленная к разбору.

## 1. Зачем управлять перегрузкой

Когда входящий поток запросов превышает скорость, с которой приложение завершает операции:

- запросы начинают накапливаться в очереди;
- растут время ответа и потребление памяти;
- занятые соединения и другие ресурсы дольше остаются недоступными;
- после всплеска нагрузка может не сразу вернуться к норме;
- без ограничений сервис рискует деградировать целиком.

Задача — не просто принять как можно больше запросов, а ограничить работу так, чтобы система продолжала обслуживать полезные запросы в заданном latency budget.

## 2. Как определить плато пропускной способности

Нельзя определить предел обслуживания только по одному значению RPS. Нагрузку увеличивают ступенями и на каждой ступени сравнивают:

- число **успешных** ответов в секунду;
- p50;
- p95;
- p99.

Условные результаты закрытого теста чтения состояния поездки:

| Одновременных запросов | Успешных ответов/сек | p50, мс | p95, мс | p99, мс |
|---:|---:|---:|---:|---:|
| 1 | 194 | 3,0 | 11,8 | 39,7 |
| 2 | 325 | 4,8 | 12,4 | 25,2 |
| 4 | 398 | 10,4 | 17,7 | 31,6 |
| 8 | 436 | 13,6 | 30,7 | 41,4 |
| 16 | 328 | 34,4 | 101,9 | 228,6 |
| 32 | 382 | 66,1 | 156,1 | 269,7 |
| 64 | 380 | 139,3 | 280,8 | 533,5 |

### Вывод по плато

- Максимум в таблице — **436 успешных ответов/сек при 8 одновременных запросах**.
- После шага с 8 клиентами система входит в область насыщения: число завершённых операций остаётся примерно около 400/сек, хотя параллельная нагрузка продолжает расти.
- На 32 клиентах throughput примерно такой же, как на 8, но p50 почти в пять раз выше.
- На 64 клиентах p99 достигает 533,5 мс и превышает условный бюджет 500 мс.
- Между 16, 32 и 64 клиентами есть колебания throughput. Для точного вывода нужны повторные прогоны, но устойчивого роста уже нет.

**Важно:** «8 клиентов» — не универсальный лимит concurrency для любого сервиса. Это точка последнего шага перед областью плато в конкретном учебном тесте.

### Что означают перцентили

- **p50** — медиана: 50% запросов завершились за это время или быстрее.
- **p95** — 95% запросов завершились за это время или быстрее; оставшиеся 5% медленнее.
- **p99** — 99% запросов завершились за это время или быстрее; оставшийся 1% медленнее.
- p99 — не максимальное время ответа.

Среднее значение может скрывать медленный «хвост». Для пользовательского API важно смотреть не только среднее и p50, но и p95/p99.

## 3. Поиск ограничивающего ресурса

Плато показывает насыщение, но само по себе не доказывает, какой ресурс стал причиной. Нужно сопоставлять метрики во времени.

Примеры гипотез:

| Гипотеза | Что наблюдать |
|---|---|
| Не хватает CPU | CPU utilization, throttling, run queue, длительность CPU-bound участков |
| Упираемся в пул соединений БД | pool utilization, ожидание выдачи соединения, число активных соединений |
| База медленно выполняет запросы | длительность SQL/Mongo запросов, explain plan, блокировки, IO |
| Есть блокировки в приложении | время ожидания lock/semaphore, contention |
| Не хватает памяти | working set, GC heap, allocation rate, Gen 2/LOH, частота и длительность GC |
| Слишком много запросов ждут | размер очереди, возраст самого старого элемента, queue wait duration |

Одна метрика редко доказывает причину. Например, высокая загрузка пула БД может быть следствием долгих запросов или долгого удержания соединений. Нужны корреляция и проверка гипотезы.

## 4. Исходные условия самостоятельной работы

Учебная модель:

| Параметр | Значение |
|---|---:|
| Память для активных операций | 96 MiB |
| Память на одну активную операцию | 4 MiB |
| Доступные соединения БД | 16 |
| Соединение БД на операцию | 1 на всё время операции |
| Длительность операции после допуска | 200 мс |
| Полный бюджет ответа | 900 мс |
| Сеть и резерв | 300 мс |
| Память для очереди | 768 KiB |
| Память на один ожидающий запрос | 16 KiB |

Все значения условны и предназначены для упражнения.

## 5. Расчёт ограничения активных операций

### По памяти

\[
96\ \text{MiB} / 4\ \text{MiB} = 24
\]

По памяти можно было бы допустить 24 активные операции.

### По соединениям БД

Доступно 16 соединений, а каждая операция занимает одно соединение:

\[
16 / 1 = 16
\]

### Итоговый лимит активных операций

Берём наиболее строгое ограничение:

\[
C_{\text{active}} = \min(24, 16) = 16
\]

**Ответ: одновременно выполняем не более 16 операций.**

## 6. Пропускная способность и закон Литтла

Одна операция длится 200 мс:

\[
W = 200\ \text{мс} = 0.2\ \text{сек}
\]

При 16 одновременно занятых местах теоретическая пропускная способность учебной модели:

\[
R = C / W = 16 / 0.2 = 80\ \text{операций/сек}
\]

Закон Литтла:

\[
L = \lambda \times W
\]

Где:
- \(L\) — среднее число запросов в системе;
- \(\lambda\) — средняя интенсивность потока;
- \(W\) — среднее время пребывания в системе.

Проверка для активных операций:

\[
L = 80 \times 0.2 = 16
\]

Это согласуется с лимитом в 16 активных операций.

**Нюанс:** закон Литтла описывает устойчивую систему и средние величины. Он не означает, что увеличение concurrency само по себе увеличивает throughput. Если ресурс уже насыщен, дополнительная параллельность чаще увеличивает ожидание.

## 7. Расчёт времени ожидания и размера очереди

Из бюджета ответа 900 мс вычитаем сеть/резерв и время самой операции:

\[
T_{\text{queue}} = 900 - 300 - 200 = 400\ \text{мс}
\]

Ожидание в очереди должно укладываться примерно в 400 мс.

### Ограничение очереди по времени

При 80 операциях/сек за 0,4 секунды система завершит:

\[
Q_{\text{time}} = 80 \times 0.4 = 32
\]

То есть очередь по времени — не более 32 ожидающих запросов в рамках этой упрощённой модели.

### Ограничение очереди по памяти

\[
Q_{\text{memory}} = 768\ \text{KiB} / 16\ \text{KiB} = 48
\]

По памяти можно разместить 48 ожидающих запросов.

### Итоговый лимит очереди

Берём более строгое ограничение:

\[
Q = \min(32, 48) = 32
\]

**Ответ:**
- максимум 16 активных операций;
- максимум 32 ожидающих запроса;
- таймаут ожидания в очереди — 400 мс.

При полностью занятых активных слотах и заполненной очереди в системе находятся до 48 запросов: 16 выполняются и 32 ожидают. Следующий запрос должен быть отклонён при допуске, а не бесконечно накапливаться.

Это вывод именно из учебной модели. Реальная очередь зависит от распределения времени обслуживания, burstiness, накладных расходов, таймаутов, размеров объектов и поведения БД.

## 8. Доля успешных запросов в пределах бюджета

По условию:
- всего поступило 1000 запросов;
- 820 завершились успешно в пределах бюджета;
- 120 получили отказ при допуске;
- 60 завершились ошибкой после допуска.

Доля успешных запросов:

\[
820 / 1000 = 0.82 = 82\%
\]

Дополнительно:
- отказы при допуске: \(120 / 1000 = 12\%\);
- ошибки после допуска: \(60 / 1000 = 6\%\).

**Ключевой момент:** знаменатель — все поступившие запросы. Нельзя исключать быстрые отказы из знаменателя, иначе метрика будет выглядеть лучше, чем реальный пользовательский результат.

Полезно отдельно учитывать:
- успешные ответы в бюджете;
- отказы при допуске;
- timeout ожидания;
- ошибки уже начатых операций;
- ответы, завершившиеся за пределами latency budget.

## 9. Профиль нагрузочного теста

Пусть \(R\) — измеренная частота, которую сервис выдерживает с приемлемыми задержками и долей ошибок.

Профиль из трёх этапов по 30 секунд:

| Этап | Длительность | Частота |
|---|---:|---:|
| Обычная нагрузка | 30 сек | \(0.5 \times R\) |
| Всплеск | 30 сек | \(1.2 \times R\) |
| Возврат к обычной | 30 сек | \(0.5 \times R\) |

Состав запросов между этапами должен оставаться одинаковым, иначе сравнение будет некорректным.

Если своего измеренного \(R\) ещё нет, оставляем частоты в виде формулы, а не подставляем произвольное число.

### Проверка до и после ограничения

Если есть тестовый стенд:

1. Подготовить одинаковые данные и одинаковый профиль нагрузки.
2. Провести прогон без нового ограничения.
3. Провести прогон с ограничением активных операций и очереди.
4. Задать memory stop limit — предел памяти, при достижении которого тест останавливается.
5. Отдельно записать фактические измерения и расчётные ожидания.
6. После всплеска измерить, сколько времени требуется, чтобы задержки, размер очереди и доля ошибок вернулись к исходным значениям.

Не следует выдавать расчётные ожидания за фактический результат теста.

## 10. Реализация на C# — ограничение concurrency и bounded queue через Channel

### Почему одного SemaphoreSlim недостаточно

`SemaphoreSlim(16)` ограничивает число операций, которые одновременно проходят внутрь критической секции. Но он **не задаёт максимальное количество ожидающих вызовов**.

Если тысяча HTTP-запросов вызовет `WaitAsync`, сотни или тысячи задач могут ждать semaphore. Это уже очередь, но она не bounded по размеру.

Для нашей учебной модели нужны два независимых ограничения:

- 16 workers — максимум 16 активных операций;
- `Channel<T>` capacity 32 — максимум 32 элемента в очереди.

Когда очередь заполнена, новый запрос отклоняется сразу. Это и есть bounded admission.

### Пример: bounded Channel + 16 workers + cancellation

Пример ниже показывает основную механику. Его можно оформить как singleton-сервис и запустить как hosted background service в ASP.NET Core. Для краткости обработчик БД представлен методом `ProcessInDatabaseAsync`.

```csharp
using System.Threading.Channels;

public sealed class OverloadQueue : BackgroundService
{
    private const int WorkerCount = 16;
    private const int QueueCapacity = 32;

    private static readonly TimeSpan QueueWaitLimit =
        TimeSpan.FromMilliseconds(400);

    private readonly Channel<WorkItem> _channel =
        Channel.CreateBounded<WorkItem>(
            new BoundedChannelOptions(QueueCapacity)
            {
                // Несколько HTTP-потоков могут одновременно писать.
                SingleWriter = false,

                // Несколько workers читают параллельно.
                SingleReader = false,

                // Не удаляем старые элементы молча.
                // При заполнении TryWrite вернёт false.
                FullMode = BoundedChannelFullMode.Wait
            });

    public async Task<Result> ExecuteAsync(
        Request request,
        CancellationToken requestAborted)
    {
        // Токен отменяет запрос, если клиент отключился.
        // Отдельный таймер ограничивает время ожидания в очереди.
        using var queueCts =
            CancellationTokenSource.CreateLinkedTokenSource(requestAborted);

        queueCts.CancelAfter(QueueWaitLimit);

        var item = new WorkItem(
            request,
            queueCts,
            new TaskCompletionSource<Result>(
                TaskCreationOptions.RunContinuationsAsynchronously));

        // TryWrite не ждёт свободного места.
        // Если 32 элемента уже ожидают, сразу отклоняем запрос.
        if (!_channel.Writer.TryWrite(item))
        {
            queueCts.Dispose();
            throw new QueueFullException();
        }

        try
        {
            // Ожидаем результат. CancellationToken отменяет ожидание,
            // если клиент ушёл или истёк общий queue wait limit.
            return await item.Completion.Task.WaitAsync(queueCts.Token);
        }
        catch (OperationCanceledException)
            when (!requestAborted.IsCancellationRequested)
        {
            // Отмена произошла по таймауту ожидания, а не из-за клиента.
            throw new QueueWaitTimeoutException();
        }
    }

    protected override async Task ExecuteAsync(
        CancellationToken stoppingToken)
    {
        var workers = Enumerable
            .Range(0, WorkerCount)
            .Select(_ => RunWorkerAsync(stoppingToken));

        await Task.WhenAll(workers);
    }

    private async Task RunWorkerAsync(CancellationToken stoppingToken)
    {
        await foreach (var item in
            _channel.Reader.ReadAllAsync(stoppingToken))
        {
            try
            {
                // Если запрос отменили, пока он стоял в очереди,
                // не тратим ресурсы на его выполнение.
                if (item.QueueCts.IsCancellationRequested)
                {
                    item.Completion.TrySetCanceled(
                        item.QueueCts.Token);
                    continue;
                }

                // Элемент уже покинул очередь — таймер ожидания больше
                // не должен ограничивать длительность самой операции.
                item.QueueCts.CancelAfter(Timeout.InfiniteTimeSpan);

                using var operationCts =
                    CancellationTokenSource.CreateLinkedTokenSource(
                        stoppingToken,
                        item.QueueCts.Token);

                var result = await ProcessInDatabaseAsync(
                    item.Request,
                    operationCts.Token);

                item.Completion.TrySetResult(result);
            }
            catch (OperationCanceledException)
            {
                item.Completion.TrySetCanceled();
            }
            catch (Exception ex)
            {
                item.Completion.TrySetException(ex);
            }
            finally
            {
                item.QueueCts.Dispose();
            }
        }
    }

    private Task<Result> ProcessInDatabaseAsync(
        Request request,
        CancellationToken cancellationToken)
    {
        // Здесь реальный вызов репозитория/БД.
        // Важно передать cancellationToken в драйвер, если он это поддерживает.
        throw new NotImplementedException();
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        _channel.Writer.TryComplete();
        await base.StopAsync(cancellationToken);
    }

    private sealed record WorkItem(
        Request Request,
        CancellationTokenSource QueueCts,
        TaskCompletionSource<Result> Completion);
}
```

### Что обеспечивает этот пример

| Механизм | Гарантия |
|---|---|
| 16 фоновых workers | Не более 16 одновременно выполняемых операций |
| Bounded Channel capacity 32 | Не более 32 ожидающих элементов в очереди |
| `TryWrite` | Быстрый отказ, если очередь заполнена |
| `CancellationToken` HTTP-запроса | Возможность прекратить ожидание/работу при отключении клиента |
| Таймер 400 мс | Ограничение времени пребывания в очереди |
| Передача токена в DB-операцию | Возможность отменить поддерживающий cancellation DB-вызов |

### Важные нюансы для production

1. **Отмена не гарантирует, что БД остановила запрос.** Это зависит от драйвера и конкретной операции. Нельзя считать соединение свободным, пока фактическая операция ещё выполняется.
2. **Отмена HTTP-ожидания не должна приводить к бесконтрольной работе в фоне.** Worker обязан проверить токен перед началом операции и передать его в нижележащий слой.
3. **Нужно аккуратно управлять временем жизни `CancellationTokenSource`.** В полноценной реализации стоит отдельно продумать гонки между истечением queue timeout и извлечением элемента worker-ом; код выше иллюстрирует модель, но требует тестов на эти гонки.
4. **`FullMode.Wait` сам по себе не означает, что нужно вызывать `WriteAsync`.** Здесь используется `TryWrite`, чтобы не создавать дополнительную неограниченную очередь ожидающих writers.
5. **Не использовать `DropOldest`/`DropWrite` для обычных команд без явной бизнес-семантики.** Молчаливое удаление запроса может потерять пользовательскую операцию.
6. Для HTTP API можно преобразовать `QueueFullException` в `429 Too Many Requests` или `503 Service Unavailable` — выбор зависит от смысла отказа и контрактов API. Для перегрузки сервера часто уместен `503`; `429` обычно обозначает rate limit клиента.
7. Нужны метрики: active workers, queue depth, oldest item age, queue wait duration, rejected count, cancelled-before-start count, operation duration, DB pool wait, успехи и ошибки.
8. Очередь должна быть ограничена не только числом элементов, но и временем ожидания. Иначе запрос может дождаться обработки уже после того, как результат потерял смысл.

### Более простой вариант с SemaphoreSlim

```csharp
private static readonly SemaphoreSlim Gate = new(16, 16);

public async Task<Result> HandleAsync(
    Request request,
    CancellationToken cancellationToken)
{
    var entered = await Gate.WaitAsync(
        TimeSpan.FromMilliseconds(400),
        cancellationToken);

    if (!entered)
        throw new QueueWaitTimeoutException();

    try
    {
        return await repository.ExecuteAsync(request, cancellationToken);
    }
    finally
    {
        Gate.Release();
    }
}
```

Этот код ограничивает число одновременно выполняемых операций и время ожидания semaphore, но **не ограничивает число ожидающих задач**. Поэтому он не реализует bounded queue capacity = 32. Для условия задачи предпочтительнее отдельная bounded очередь, например `Channel<T>`.

## 11. Короткая проверка понимания

1. Если длительность операции увеличится с 200 до 400 мс, а активных мест останется 16:
   \[
   R = 16 / 0.4 = 40\ RPS
   \]

2. Если память на активную операцию вырастет с 4 до 8 MiB:
   \[
   96 / 8 = 12
   \]
   Ограничение по БД остаётся 16, значит итоговый лимит — 12 активных операций.

3. Почему `SemaphoreSlim(16)` не решает задачу полностью? Потому что ограничивает активные проходы, но не максимальное число ожидающих задач.

## 12. Итоговые ответы по самостоятельной работе

| № | Результат |
|---:|---|
| 1 | Плато начинается после шага с 8 клиентами; throughput перестаёт устойчиво расти, перцентили увеличиваются |
| 2 | Гипотезу о bottleneck нужно проверять метриками соответствующего ресурса |
| 3 | Активные операции: `min(96 / 4, 16) = 16` |
| 4 | Throughput модели: `16 / 0.2 = 80 RPS` |
| 5 | Queue wait budget: `900 - 300 - 200 = 400 мс`; очередь: `min(80 × 0.4, 768 / 16) = 32` |
| 6 | Успех в пределах бюджета: `820 / 1000 = 82%` |
| 7 | Профиль: 30 сек при `0.5 × R`, 30 сек при `1.2 × R`, 30 сек при `0.5 × R` |
| 8 | Провести сравнимые прогоны до/после ограничений; измерить память, очередь, latency, ошибки и время восстановления |

## 13. Что важно запомнить для System Design / Senior interview

- Не путать **concurrency** и **throughput**.
- После насыщения увеличение concurrency может только увеличить latency и расход ресурсов.
- Смотреть на p95/p99, а не только на среднее время.
- Ограничивать отдельно активную работу и ожидающую очередь.
- Ограничивать очередь одновременно по размеру и по времени ожидания.
- Учитывать все входящие запросы при расчёте success rate; быстрый отказ всё равно является неуспешным пользовательским запросом.
- Отказ при перегрузке лучше бесконечного накопления запросов.
- `SemaphoreSlim` ограничивает параллелизм, но не даёт bounded queue.
- `Channel<T>` с bounded capacity и фиксированным числом workers позволяет явно задать очередь и concurrency.
- Отмена должна проходить через все слои, но реальное прекращение DB-операции зависит от драйвера.
- Расчётная модель — это гипотеза; окончательные лимиты выбираются по нагрузочным тестам и наблюдаемым SLO.

---

## Источник

Hexlet, курс «System Design», урок «Монолитное приложение → Управление перегрузкой». Учебные данные и формулировки задачи взяты из предоставленного HTML-урока. Пример `Channel<T>` и пояснения к реализации добавлены в конспект отдельно как практическое расширение.


---

# 14. Полноценная bounded queue на C# (.NET 8)

В предыдущем разделе был показан общий принцип `Channel<T>`. Ниже — более законченный вариант, который можно использовать как основу для ASP.NET Core приложения.

## 14.1. Требования учебной модели

| Параметр | Значение |
|---|---:|
| Одновременно выполняемых операций | 16 |
| Максимум ожидающих запросов | 32 |
| Максимальное ожидание в очереди | 400 мс |
| При заполненной очереди | Немедленный отказ |
| Отмена со стороны HTTP-клиента | Передаётся в обработку |
| Отмена во время ожидания | Запрос не должен стартовать позже |

Схема:

```text
HTTP requests
     |
     v
TryWrite() -----------------------> Queue full -> reject
     |
     v
Bounded Channel (capacity = 32)
     |
     +---- Worker 1 ----+
     +---- Worker 2 ----+
     |       ...        |  максимум 16 активных операций
     +---- Worker 16 ---+
              |
              v
          Database
```

`Channel` ограничивает количество элементов, ожидающих чтения. Количество workers ограничивает concurrency. Это два разных лимита.

## 14.2. Реализация

Ниже код с отдельными состояниями элемента очереди:

- `0` — ожидает в очереди;
- `1` — worker забрал элемент и начал выполнение;
- `2` — элемент отменён до старта.

Переходы выполняются через `Interlocked.CompareExchange`. Это важно: timeout и worker могут сработать почти одновременно. Только одна сторона должна выиграть гонку — либо запрос отменяется до старта, либо worker начинает его выполнять.

```csharp
using System.Threading.Channels;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

public sealed class BoundedRideProcessor : BackgroundService
{
    private const int WorkerCount = 16;
    private const int QueueCapacity = 32;

    private static readonly TimeSpan QueueWaitLimit =
        TimeSpan.FromMilliseconds(400);

    private readonly IServiceScopeFactory _scopeFactory;

    private readonly Channel<WorkItem> _queue =
        Channel.CreateBounded<WorkItem>(
            new BoundedChannelOptions(QueueCapacity)
            {
                FullMode = BoundedChannelFullMode.Wait,
                SingleReader = false,
                SingleWriter = false,
                AllowSynchronousContinuations = false
            });

    public BoundedRideProcessor(IServiceScopeFactory scopeFactory)
    {
        _scopeFactory = scopeFactory;
    }

    public async Task<RideResult> EnqueueAsync(
        RideRequest request,
        CancellationToken requestAborted)
    {
        requestAborted.ThrowIfCancellationRequested();

        var item = new WorkItem(request, requestAborted, QueueWaitLimit);

        // Регистрации создаются до помещения в канал:
        // отмена может произойти даже в момент admission.
        item.RegisterCancellation();

        // TryWrite не ждёт освобождения места и не создаёт
        // дополнительную очередь ожидающих writers.
        if (!item.IsPending || !_queue.Writer.TryWrite(item))
        {
            item.Dispose();

            if (requestAborted.IsCancellationRequested)
                requestAborted.ThrowIfCancellationRequested();

            throw new QueueFullException();
        }

        // Если клиент отключился, HTTP-обработчик перестаёт ждать.
        // Сам worker также получит requestAborted и должен отменить
        // нижележащую операцию, если она поддерживает cancellation.
        return await item.Completion.Task.WaitAsync(requestAborted);
    }

    protected override async Task ExecuteAsync(
        CancellationToken stoppingToken)
    {
        var workers = Enumerable
            .Range(0, WorkerCount)
            .Select(_ => RunWorkerAsync(stoppingToken));

        try
        {
            await Task.WhenAll(workers);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Ожидаемая остановка приложения.
        }
        finally
        {
            // Не оставляем HTTP-запросы навечно ожидающими,
            // если приложение останавливается с элементами в очереди.
            while (_queue.Reader.TryRead(out var item))
            {
                item.CancelBecauseHostIsStopping();
                item.Dispose();
            }
        }
    }

    private async Task RunWorkerAsync(CancellationToken stoppingToken)
    {
        try
        {
            await foreach (var item in _queue.Reader.ReadAllAsync(stoppingToken))
            {
                // Если timeout или отмена клиента выиграли гонку,
                // элемент уже не pending и выполнять его нельзя.
                if (!item.TryStart())
                {
                    item.Dispose();
                    continue;
                }

                try
                {
                    using var operationCts =
                        CancellationTokenSource.CreateLinkedTokenSource(
                            stoppingToken,
                            item.RequestAborted);

                    await using var scope = _scopeFactory.CreateAsyncScope();

                    var handler = scope.ServiceProvider
                        .GetRequiredService<IRideRequestHandler>();

                    var result = await handler.HandleAsync(
                        item.Request,
                        operationCts.Token);

                    item.Completion.TrySetResult(result);
                }
                catch (OperationCanceledException)
                    when (stoppingToken.IsCancellationRequested)
                {
                    item.Completion.TrySetCanceled(stoppingToken);
                }
                catch (OperationCanceledException)
                    when (item.RequestAborted.IsCancellationRequested)
                {
                    item.Completion.TrySetCanceled(item.RequestAborted);
                }
                catch (Exception ex)
                {
                    item.Completion.TrySetException(ex);
                }
                finally
                {
                    item.Dispose();
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Worker завершает работу при shutdown.
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        // Запрещаем новые записи. Уже принятые элементы будут обработаны
        // либо отменены в shutdown-пути ExecuteAsync.
        _queue.Writer.TryComplete();

        await base.StopAsync(cancellationToken);
    }

    private sealed class WorkItem : IDisposable
    {
        // 0 = queued, 1 = started, 2 = cancelled before start.
        private int _state;

        private readonly CancellationTokenSource _queueTimeoutCts;
        private CancellationTokenRegistration _requestRegistration;
        private CancellationTokenRegistration _timeoutRegistration;

        public RideRequest Request { get; }
        public CancellationToken RequestAborted { get; }

        public TaskCompletionSource<RideResult> Completion { get; } =
            new(TaskCreationOptions.RunContinuationsAsynchronously);

        public bool IsPending => Volatile.Read(ref _state) == 0;

        public WorkItem(
            RideRequest request,
            CancellationToken requestAborted,
            TimeSpan queueWaitLimit)
        {
            Request = request;
            RequestAborted = requestAborted;

            _queueTimeoutCts = new CancellationTokenSource();
            _queueTimeoutCts.CancelAfter(queueWaitLimit);
        }

        public void RegisterCancellation()
        {
            _requestRegistration = RequestAborted.Register(
                static state => ((WorkItem)state!).CancelByClient(),
                this);

            _timeoutRegistration = _queueTimeoutCts.Token.Register(
                static state => ((WorkItem)state!).CancelByQueueTimeout(),
                this);
        }

        public bool TryStart()
        {
            // Только один участник гонки может изменить 0 -> 1.
            var started = Interlocked.CompareExchange(ref _state, 1, 0) == 0;

            if (started)
            {
                // После старта операции queue timeout больше не действует.
                // Время выполнения регулируется отдельным operation timeout,
                // если он нужен приложению.
                _timeoutRegistration.Dispose();
                _queueTimeoutCts.Dispose();
            }

            return started;
        }

        private void CancelByClient()
        {
            if (Interlocked.CompareExchange(ref _state, 2, 0) == 0)
                Completion.TrySetCanceled(RequestAborted);
        }

        private void CancelByQueueTimeout()
        {
            if (Interlocked.CompareExchange(ref _state, 2, 0) == 0)
                Completion.TrySetException(new QueueWaitTimeoutException());
        }

        public void CancelBecauseHostIsStopping()
        {
            if (Interlocked.CompareExchange(ref _state, 2, 0) == 0)
                Completion.TrySetException(new ServiceStoppingException());
        }

        public void Dispose()
        {
            _requestRegistration.Dispose();
            _timeoutRegistration.Dispose();
            _queueTimeoutCts.Dispose();
        }
    }
}

public interface IRideRequestHandler
{
    Task<RideResult> HandleAsync(
        RideRequest request,
        CancellationToken cancellationToken);
}

public sealed record RideRequest(string RideId);
public sealed record RideResult(string RideId, string Status);

public sealed class QueueFullException : Exception { }
public sealed class QueueWaitTimeoutException : Exception { }
public sealed class ServiceStoppingException : Exception { }
```

> Примечание по применению: пример показывает bounded admission, фиксированный пул workers и безопасное разрешение гонки между стартом и отменой. Перед production-использованием его нужно покрыть конкурентными тестами и согласовать политику shutdown, таймауты операции и обработку ошибок с контрактом конкретного API.

## 14.3. Регистрация в ASP.NET Core DI

Процессор должен быть одним singleton-экземпляром: иначе каждый экземпляр сервиса получит собственные 16 workers и очередь на 32 элемента, и общий лимит перестанет быть равен заданным значениям.

```csharp
builder.Services.AddSingleton<BoundedRideProcessor>();

builder.Services.AddHostedService(
    sp => sp.GetRequiredService<BoundedRideProcessor>());

builder.Services.AddScoped<IRideRequestHandler, RideRequestHandler>();
```

`IRideRequestHandler` зарегистрирован как scoped, потому что он может использовать scoped зависимости, например `DbContext`. Worker создаёт отдельный scope на каждый запрос.

Пример endpoint:

```csharp
app.MapPost(
    "/rides/read",
    async (
        RideRequest request,
        BoundedRideProcessor processor,
        HttpContext httpContext) =>
    {
        try
        {
            var result = await processor.EnqueueAsync(
                request,
                httpContext.RequestAborted);

            return Results.Ok(result);
        }
        catch (QueueFullException)
        {
            return Results.StatusCode(
                StatusCodes.Status503ServiceUnavailable);
        }
        catch (QueueWaitTimeoutException)
        {
            return Results.StatusCode(
                StatusCodes.Status503ServiceUnavailable);
        }
    });
```

В реальном API лучше возвращать согласованное тело ошибки, например Problem Details, и логировать причину отказа. `503` здесь выбран как пример отказа из-за временной перегрузки сервиса. Если ограничение связано с индивидуальной квотой клиента, семантика `429` может быть уместнее.

## 14.4. Как ведёт себя очередь

Предположим, все 16 workers заняты:

| Состояние | Активные | Ожидают в Channel | Результат для нового запроса |
|---|---:|---:|---|
| Есть свободные workers | меньше 16 | 0 | Worker забирает работу |
| Все workers заняты | 16 | 0 | Запрос помещается в очередь |
| Очередь заполнена | 16 | 32 | Новый запрос сразу отклоняется |
| Запрос ждёт более 400 мс | 16 или меньше | до 32 | Он отменяется до старта, если timeout выиграл гонку |
| Клиент отключился в очереди | 16 или меньше | элемент может ещё физически лежать в Channel | Элемент помечается отменённым и будет пропущен worker-ом |

### Важный нюанс: отменённый элемент не удаляется из Channel мгновенно

`Channel<T>` не предоставляет произвольного удаления элемента из середины очереди. Поэтому отменённая задача может физически оставаться в буфере до тех пор, пока worker её не прочитает. При этом она уже не будет выполнена.

Это безопасно с точки зрения bounded memory: буфер всё равно ограничен 32 элементами. Но отменённые элементы временно занимают capacity. Если отмен много, метрика queue depth может включать tombstones — элементы, которые уже не будут исполняться.

Если требуется немедленно освобождать слот при отмене, понадобится другая структура очереди с поддержкой удаления/компактизации либо отдельный admission controller. Это усложняет синхронизацию и не всегда оправдано.

## 14.5. Что именно гарантируется

| Механизм | Гарантия |
|---|---|
| `WorkerCount = 16` | Не более 16 одновременно выполняемых обработчиков на один экземпляр приложения |
| `Channel` capacity = 32 | Не более 32 элементов физически находятся в буфере очереди |
| `TryWrite` | Нет дополнительной очереди ожидающих producers |
| `QueueWaitLimit = 400 ms` | Запрос не должен начать работу после истечения queue timeout |
| `RequestAborted` | Отмена клиента передаётся обработчику и DB-слою |
| `Interlocked.CompareExchange` | Гонка между timeout/cancel и стартом разрешается единственным переходом состояния |

**Важно для масштабирования:** это лимиты на один экземпляр приложения. Если запущено 3 реплики, суммарно система может иметь до 48 активных workers и до 96 элементов в локальных очередях. Для глобального лимита на все реплики нужен распределённый механизм допуска или ограничение на уровне общей зависимости.

## 14.6. Метрики и тесты

Минимальный набор метрик:

- `active_workers` — сколько workers выполняют работу;
- `queue_depth` — сколько элементов находится в буфере;
- `queue_wait_duration` — сколько запросы ждут до старта;
- `queue_rejected_total` — сколько запросов отклонено из-за заполнения;
- `queue_timeout_total` — сколько запросов превысили 400 мс ожидания;
- `cancelled_before_start_total` — сколько отменено до выполнения;
- `operation_duration` — длительность активной операции;
- `operation_failed_total` — ошибки после старта;
- DB connection pool wait и длительность запросов к БД.

Проверки конкурентности:

1. Отправить больше 16 долгих запросов и убедиться, что одновременно выполняется не больше 16.
2. Заполнить очередь и проверить, что следующий запрос сразу получает отказ.
3. Отменить запрос, пока он стоит в очереди, и убедиться, что handler его не выполняет.
4. Дать запросу простоять более 400 мс и проверить queue timeout.
5. Отменить запрос после старта и проверить, что token дошёл до обработчика и DB-драйвера.
6. Остановить приложение с непустой очередью и убедиться, что ожидающие HTTP-запросы не зависают.
7. Повторить тест с несколькими репликами и проверить, что локальные лимиты не принимаются за глобальные.

