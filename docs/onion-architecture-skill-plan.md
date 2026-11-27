# План скіла Onion Architecture

Скіл задаватиме правила Onion Architecture для проєктування, реалізації та рев’ю бекенду DevDigest. Залежності у вихідному коді спрямовані до домену, щоб бізнес-правила можна було перевіряти окремо від HTTP, бази даних і зовнішніх сервісів.

## Обсяг

- Бекенд-пакети `server/` і `reviewer-core/`. Для них скіл визначить межі шарів і покаже приклади з DevDigest.
- Командний скіл із назвою Onion Architecture та ідентифікатором `onion-architecture`. Запропоноване розташування — `.claude/skills/onion-architecture/` за [конвенцією репозиторію](../.claude/skills/README.md).
- Локальна перевірка виявляє нові порушення правил залежностей у `server/` та `reviewer-core/`. Підключення до GitHub Actions відкладено.

## Стек і запропоновані правила

| Стек DevDigest | Як застосувати Onion Architecture |
| --- | --- |
| [Fastify 5, Zod 3, `fastify-type-provider-zod` 4, SSE](../server/package.json) | HTTP-плагін перевіряє запит за спільною Zod-схемою, перетворює його на вхідні дані сценарію та формує відповідь. Домен контролює бізнес-інваріанти. HTTP-помилки й SSE лишаються на зовнішній межі. [Інкапсуляція Fastify](https://fastify.dev/docs/v5.12.x/Reference/Encapsulation/), [валідація та серіалізація](https://fastify.dev/docs/v5.12.x/Reference/Validation-and-Serialization/), [сумісність із Zod 3](https://github.com/turkerdev/fastify-type-provider-zod/blob/main/README.md#zod-compatibility) |
| [Drizzle ORM 0.45, Drizzle Kit, Postgres.js, PostgreSQL із pgvector](../server/README.md) | SQL, міграції, `Db`, типи рядків і `tx` належать адаптеру сховища. Сценарій визначає, яка операція має бути атомарною, а адаптер реалізує її транзакцією й повертає типи сценарію. [Транзакції Drizzle](https://orm.drizzle.team/docs/transactions), [міграції](https://orm.drizzle.team/docs/drizzle-kit-generate), [векторний пошук](https://orm.drizzle.team/docs/guides/vector-similarity-search) |
| [TypeScript, Node.js та наявний DI](../server/src/app.ts) | `buildApp` і `platform/container.ts` складають залежності. Сценарій отримує потрібні залежності через параметри або конструктор. Внутрішній шар визначає вузькі порти для меж вводу-виводу. [Composition Root](https://blog.ploeh.dk/2011/07/28/CompositionRoot/) |
| [LLM, GitHub, git та інструменти індексації](../server/src/platform/container.ts) | SDK та зовнішні процеси лишаються в адаптерах. Наявна ін’єкція `LLMProvider` у `reviewPullRequest` є прикладом порту. Схему структурованої відповіді LLM застосовуємо на межі з провайдером. [Точка входу рушія](../reviewer-core/src/review/run.ts), [Ports and Adapters](https://alistair.cockburn.us/hexagonal-architecture) |
| [Vitest і Testcontainers](../TESTING.md) | Сценарії тестуються зі стабами портів. HTTP перевіряється через `app.inject()`, SQL і транзакції — у `*.it.test.ts` із реальним Postgres. [Тестування Fastify](https://fastify.dev/docs/v5.12.x/Guides/Testing/), [Testcontainers для PostgreSQL](https://node.testcontainers.org/modules/postgresql/) |

## Запропоновані кроки

1. **Описати межі й тригери в `SKILL.md`.** Додати матрицю дозволених імпортів для домену, сценаріїв, адаптерів і точки складання. Урахувати `import type`. Прив’язати приклади структури до наявних `server/src/modules/<name>/` та створювати порти там, де сценарій перетинає конкретну межу вводу-виводу.
2. **Показати один сценарій від HTTP до бази.** Для `examples.md` використати оновлення агента. Зараз [`AgentsService`](../server/src/modules/agents/service.ts) отримує весь `Container` і сам створює `AgentsRepository`. У прикладі маршрут передає дані й `workspaceId` сценарію, сценарій використовує вузький порт, а Drizzle-адаптер зберігає оновлення та історію версій. Додати короткий приклад наявного `LLMProvider` у `reviewer-core`.
3. **Підключити скіл до бекенд-роботи.** Запропонувати обов’язковий тригер у `server/AGENTS.md` і `reviewer-core/AGENTS.md`, запис у каталозі скілів та `references.md` із джерелами й посиланнями на наявні скіли Fastify, Drizzle, PostgreSQL, Zod і TypeScript. Запропонований перший обсяг — нові модулі й код, якого торкається поточна зміна.
4. **Додати локальну перевірку.** Спочатку перевірити правила на модулі `agents`, потім застосувати їх до обох бекенд-пакетів. [Команди запуску](../TESTING.md#onion-architecture).

## Локальна перевірка залежностей

- **Правила імпортів.** Використати наявний `dependency-cruiser` v17 в окремій команді. Вона перевіряє весь граф бекенду, включно з новими файлами, міжпакетними TypeScript-аліасами, реекспортами, `import type` і циклами. Наприклад, імпорт типу `Db` зі сценарію має завершувати перевірку помилкою. Помилка аналізу або нерозпізнаний внутрішній імпорт також зупиняє перевірку. Чинний адаптер індексації повертає порожній граф при збої, тому перевірка запускає аналіз окремо. [Адаптер індексації](../server/src/adapters/depgraph/index.ts), [правила dependency-cruiser](https://github.com/sverweij/dependency-cruiser/blob/v17.4.3/doc/rules-reference.md), [обробка TypeScript-залежностей](https://github.com/sverweij/dependency-cruiser/blob/v17.4.3/doc/options-reference.md#tsprecompilationdeps-include-typescript-dependencies-that-exist-before-compilation)
- **Наявні порушення.** Під час підключення зафіксувати точний список наявних порушень за правилом і парою файлів. Видаляти записи разом із виправленнями. Щоб локально перевірити додавання записів, передати `--base` із SHA коміту, що вже містить список. [Відомі порушення в dependency-cruiser v17](https://github.com/sverweij/dependency-cruiser/blob/v17.4.3/doc/cli.md#--ignore-known-ignore-known-violations)
- **Критерії приймання.** Зафіксовані порушення проходять перевірку. Новий заборонений імпорт, зокрема через аліас або `import type`, завершує команду помилкою й показує правило та пару файлів. Збій аналізу теж завершує команду помилкою. Запуск із `--base` виявляє розширення списку винятків.

## Першоджерела

- Джеффрі Палермо описує напрям залежностей до домену, показує вертикальний зріз і пояснює, як відокремити інфраструктуру. [Onion Architecture, частина 1](https://jeffreypalermo.com/2008/07/the-onion-architecture-part-1/), [частина 2](https://jeffreypalermo.com/2008/07/the-onion-architecture-part-2/), [частина 3](https://jeffreypalermo.com/2008/08/the-onion-architecture-part-3/), [підсумок після чотирьох років](https://jeffreypalermo.com/2013/08/onion-architecture-part-4-after-four-years/).
- Алістер Кокберн показує, як тестовий адаптер може замінити базу даних. Роберт Мартін пояснює, як сценарій викликає зовнішній адаптер через інтерфейс, визначений усередині. [Hexagonal Architecture](https://alistair.cockburn.us/hexagonal-architecture), [The Clean Architecture](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html#the-dependency-rule).
- Інженери Netflix описують, як зміни адаптерів дозволили зберегти бізнес-логіку. [Ready for Changes with Hexagonal Architecture](https://netflixtechblog.com/ready-for-changes-with-hexagonal-architecture-b315ec967749).
