# План покращень архітектури DevDigest

Аудит worktree `codex/frontend-ui-architecture` на базі `ad67543`, 27 листопада 2026. Охоплено Next.js Studio, Fastify API, Postgres і repo-intel, reviewer-core, браузерний runner та CI. [Чекліст реалізації](todo.md)

## Що варто зробити спочатку

Перший етап має дати відтворюваний запуск зібраного API та однозначний результат review. Скасований запуск має лишатися скасованим, успішний має публікувати повний результат, а UI має отримувати стан із БД навіть після обриву SSE. Другий етап має прибрати залежність PR detail від повного списку й зберегти можливість переглянути останній імпортований стан офлайн.

Поточний поділ на Studio, API та інжектований review engine підходить для цих змін. Thin pages у `/agents`, передача API-дій у `DiffViewer` через callback, адаптери Fastify та обов’язковий grounding у рушії дають робочі зразки для наступних змін. [Архітектура](../README.md#architecture), [правила client](../client/AGENTS.md), [публічний API рушія](../reviewer-core/README.md#public-api)

## P1 · Запуск, цілісність і видимий стан

### 1. Запуск зібраного API · S

`npm run build` успішно створює `dist/server/src/server.js`, а `npm start` очікує `dist/server.js`. Прямий запуск згенерованого файла теж падає, бо Node не розв’язує `@devdigest/reviewer-core` з TypeScript `paths`. Вибрати підтримуваний runtime entry для зібраного API. Для поточної структури практичний перший варіант — збірка, що розв’язує внутрішні alias і включає runtime-ресурси, плюс smoke-перевірка команди `start`. Окремо зберегти явний entry для dev і test suite. [package.json](../server/package.json), [tsconfig.json](../server/tsconfig.json), [CI запускає через tsx](../.github/workflows/e2e-web.yml), [Node.js package entry points](https://nodejs.org/docs/latest-v22.x/api/packages.html#package-entry-points)

### 2. Атомарно завершувати review run · M

`runOneAgent` окремо записує review, findings, reviewed SHA, статус і trace. Помилка після будь-якого із цих кроків може залишити частковий review або позначити як failed запуск із уже видимими findings. `cancelRunIfRunning` використовує guard за статусом, а `completeAgentRun` оновлює рядок лише за ID. Перевіряти скасування після останнього виклику моделі й атомарно вибирати terminal status. Зібрати операції успішного завершення в одну коротку транзакцію Drizzle, опублікувати завершення після commit. LLM і git виклики залишити поза транзакцією. Додати атомарність створення batch run rows і окремо визначити поведінку видалення активного run. [Executor](../server/src/modules/reviews/run-executor.ts#L190), [run repository](../server/src/modules/reviews/repository/run.repo.ts#L77), [створення batch](../server/src/modules/reviews/service.ts#L103), [checkpoint рушія](../reviewer-core/src/review/run.ts#L162), [Drizzle transactions](https://orm.drizzle.team/docs/transactions)

### 3. Узгодити вердикт та експорт після grounding · S

Якщо grounding відкидає всі findings, Studio може отримати `request_changes` і score 100, а експорт за тими самими даними повертає `APPROVE`. Це підтвердив тест зі stubbed LLM. Узгодити політику у reviewer-core. Рекомендований варіант — рішення за grounded findings і явно заданим порогом. Зберегти можливість застосувати різні пороги за призначенням і позначити їх у продукті. Перевірити також текстовий summary, який може посилатися на відкинуту знахідку. Випадок без доступного diff потребує окремого результату, бо `diffFromPrFiles` може побудувати порожній diff при відсутніх patches. [Grounding і score](../reviewer-core/src/review/run.ts#L190), [GitHub event](../reviewer-core/src/output/to-review.ts#L148), [fallback diff](../server/src/modules/reviews/diff-loader.ts)

### 4. Прив’язати стан запуску в UI до БД · M

`RunStatus` викликає `onDone`, коли SSE переходить у стан disconnected. Затримка або обрив каналу можуть випередити запис результату. Обидва polling hooks читають статус, але список відгуків оновлюється через callback із FindingsTab. Зосередити ключі та інвалідацію в review data hooks. Підписки мають обслуговувати live log, а підтверджений перехід у terminal status має оновлювати history, findings і score PR. Зберігати події за run ID при зміні набору активних запусків і підтримати відновлення каналу без повторного показу тих самих подій. [Query hooks](../client/src/lib/hooks/reviews.ts), [RunStatus](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/RunStatus/RunStatus.tsx), [SSE endpoint](../server/src/modules/reviews/routes.ts#L46), [TanStack Query invalidation](https://tanstack.com/query/v5/docs/framework/react/guides/query-invalidation)

### 5. Обмежити область дії клавіатурних команд findings · S

Кожен відкритий accordion монтує `FindingsPanel` з власним слухачем у `window`. Одна клавіша може змінити знахідки в кількох runs. Обробляти команди в панелі з реальним фокусом. Використовувати спільний guarded callback для кнопки й shortcut та стабільний finding ID для вибору після фільтрування. Зробити toggle нативною кнопкою з `aria-expanded`, окремою від кнопки видалення. RTL-тест має монтувати два відкриті runs. [FindingsPanel](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/FindingsPanel/FindingsPanel.tsx#L26), [Accordion](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/ReviewRunAccordion/ReviewRunAccordion.tsx), [React state ownership](https://react.dev/learn/sharing-state-between-components), [WAI-ARIA accordion](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/)

## P2 · Читання PR, індексація й контракти

### 6. Завантажувати PR напряму за repo ID і номером · M

Пряме посилання на PR спочатку викликає `usePulls(repoId)`, знаходить UUID у повному списку і лише потім запитує detail. Список може ініціювати виклики GitHub і SQL-записи навіть на detail-сторінці, а Retry при помилці першого запиту викликає refetch detail без UUID. Дати API точковий read за ключем `(repoId, number)` з наявним unique index. Зберегти UUID у відповіді для решти review API. Покрити прямий вхід із порожнім кешем, відсутній PR, тимчасову помилку і повторну спробу. [PR page](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/page.tsx#L28), [usePulls](../client/src/lib/hooks/core.ts#L102), [PR list endpoint](../server/src/modules/pulls/routes.ts#L26), [schema](../server/src/db/schema/pulls.ts)

### 7. Розділити читання і синхронізацію PR · M

Обидва GET можуть синхронно викликати GitHub і записувати дані. Detail по черзі видаляє й додає files і commits, а потім оновлює PR. Fallback review читає збережені patches за PR ID. Перенести синхронізацію в явну операцію refresh або наявне планування. Зберігати атомарний snapshot body, files, commits і SHA. Коли сервер бере fallback diff, він має знати, якій ревізії належать patches. Перевірити офлайн-читання, rollback, паралельні refresh і перехід PR на новий head. [PR detail endpoint](../server/src/modules/pulls/routes.ts#L160), [refresh repo](../server/src/modules/repos/service.ts), [fallback diff loader](../server/src/modules/reviews/diff-loader.ts)

### 8. Серіалізувати публікацію repo-intel · M

Full та incremental pipeline змінюють symbols, refs, facts, rank і cache окремими операціями. Спільна черга дозволяє кілька jobs одночасно, а `withTimeout` завершує очікування promise без зупинки самої роботи. Для початку забезпечити одного writer на repo ID і публікувати узгоджений набір даних разом із SHA та status. Готувати дані поза транзакцією. Якщо обсяг або читання під час індексації завадять короткій транзакції, перевірити підхід із підготовкою нової версії індексу і перемиканням активної. В окремому вимірюванні перевірити час синхронного парсингу, оскільки таймер у тому ж event loop не може його перервати. [Full index](../server/src/modules/repo-intel/pipeline/full.ts#L124), [incremental index](../server/src/modules/repo-intel/pipeline/incremental.ts#L207), [JobRunner](../server/src/platform/jobs.ts#L30), [timeout helper](../server/src/platform/resilience.ts#L13)

### 9. Зробити контракти API єдиним джерелом · M

`client` і `server` мають окремі копії `@devdigest/shared`. Порівняння виявило розбіжності у п’яти файлах, зокрема в типах адаптерів і схемах з OpenRouter. Визначити спільні runtime DTO окремо від серверних портів. Спочатку провести один вертикальний зріз через старт review і run status. Використати Zod для тіла запиту та відповідей Fastify, типи вивести зі схем. Перед зміною `RunRequest` зафіксувати поведінку для порожнього тіла, `agentId`, `all` і їх комбінацій. Перевірити сумісність контрактним тестом і прив’язати CI до джерела схем. [Client aliases](../client/tsconfig.json), [server contracts](../server/src/vendor/shared/index.ts), [review routes](../server/src/modules/reviews/routes.ts#L24), [Fastify validation and serialization](https://fastify.dev/docs/v5.6.x/Reference/Validation-and-Serialization/)

### 10. Збирати map chunks за точними межами файлів · S

`sliceDiff` шукає підрядок у заголовку й перечитує весь raw diff для кожного файла. Тест підтвердив, що chunk для `notes.md` захоплює `notes.md.bak`. Використати точні межі з парсера або побудувати мапу секцій один раз. Покрити префікси, пробіли, quoted paths, rename і fallback для збережених patches. Після цього виміряти токени й час map-reduce на великих PR, щоб вирішити, чи потрібен окремий бюджет для файлів і запитів. [sliceDiff](../reviewer-core/src/review/reduce.ts#L57), [map-reduce](../reviewer-core/src/review/run.ts#L141), [git diff parser](../server/src/adapters/git/diff-parser.ts)

## P3 · Межі UI, історія і тестова інфраструктура

### 11. Винести оркестрацію PR з route entry · M

Поточний page одночасно обробляє params, URL, API-запити, мутації, таби, trace і стани помилок. Нехай Server Component адаптує `params`, colocated client view координує screen, а review hooks керують кешем. Звузити Suspense до компонента, що читає URL, якщо це дає незалежний fallback. Визначити допустимі `tab` і `trace`, зберігати сторонні query params та перевірити Back/Forward за обраною політикою історії. Для agent drafts зафіксувати reset при зміні ID та поведінку при refetch того ж агента. Вимірювати bundle після змін. Поточний PR detail має 213 kB First Load JS у звіті Next.js. [PR page](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/page.tsx), [root layout](../client/src/app/layout.tsx), [agent draft](../client/src/app/agents/%5Bid%5D/_components/AgentEditor/_components/ConfigTab/ConfigTab.tsx), [Next.js Server and Client Components](https://nextjs.org/docs/15/app/getting-started/server-and-client-components)

### 12. Обмежити вартість читання історії · M

Список PR завантажує всі review rows для набору PR, щоб вибрати останнє score, а reviews service читає ім’я кожного унікального агента окремо. Запис версії агента також варто перевірити окремим тестом паралельного оновлення. Два збереження можуть прочитати той самий номер версії, а вставка snapshot придушує конфлікт. Спершу виміряти плани і число SQL-запитів на репрезентативному обсязі. Для історії перевірити batching, latest-row query, стабільне сортування і pagination. Кандидати на індекси — фактичні фільтри та порядок у run history, reviews і findings. Для агента забезпечити атомарність зміни конфігурації і snapshot, з явною політикою конфлікту. [Latest score](../server/src/modules/pulls/routes.ts#L114), [review service](../server/src/modules/reviews/service.ts#L160), [agent version write](../server/src/modules/agents/repository.ts#L112), [PostgreSQL 16 multicolumn indexes](https://www.postgresql.org/docs/16/indexes-multicolumn.html)

### 13. Посилити CI та runner навколо існуючих сценаріїв · M

Вирівняти path filters зі справжніми залежностями. Зміни `reviewer-core/**` уже запускають server-unit, але пропускають server-integration та browser e2e, які також імпортують код рушія. Перевіряти обов’язкову доступність Docker в integration lane. У runner тимчасовий тест із підставним CLI підтвердив, що порожній flow проходить, а помилка `stdoutIncludes` не створює скриншот. Додати валідацію specs і збір артефактів для обох типів помилки. Потім запускати один ключовий flow на побудованому API та production build клієнта. Узгодити локальний boot і CI, закріпити версію browser CLI та додати regression smoke для прямого входу в PR. [Workflow integration](../.github/workflows/server-integration.yml), [workflow e2e](../.github/workflows/e2e-web.yml), [runner](../e2e/run.ts#L53), [локальний runner](../scripts/e2e.sh), [стратегія тестів](../TESTING.md)

## Умови для подальших змін

- **Доступ поза локальною машиною.** Поточний API використовує local auth і перевірки Host та Origin. Якщо продукт отримає кілька workspace або віддалений доступ, спочатку забезпечити перевірку належності об’єкта у спільному service/repository boundary, зокрема для run trace, cancel, SSE і repo-intel. Покрити негативні cases через Fastify `inject`. [Local guard](../server/src/platform/local-only.ts), [review routes](../server/src/modules/reviews/routes.ts#L46), [repo-intel routes](../server/src/modules/repo-intel/routes.ts#L32)
- **Обсяг даних і витрати.** Виміряти число API і GitHub викликів на прямий вхід у PR, час отримання review history на великому наборі та час і токени map-reduce. Після цього обирати конкретні індекси, chunk budgets і межі lazy loading.
- **View, API та engine.** URL володіє навігацією, TanStack Query — snapshot persisted data, Fastify — переходами та записами, reviewer-core — обробкою diff і правилами grounded результату.

## Перевірки аудиту

- Збірка Next.js пройшла. TypeScript перевірено в усіх чотирьох пакетах. Для `e2e` використано TypeScript та Node types із наявних залежностей server, бо офлайн-інсталяція `e2e` не мала `tsx` у кеші.
- Наявні suites пройшли: client 34/34, reviewer-core 23/23, server unit 175/175 після повтору без успадкованих `GIT_CONFIG_*`. Перший server run мав 174/175: Git отримав `GIT_CONFIG_COUNT` без усіх відповідних ключів і зупинився до перевірки scrub. Тестові залежності для трьох пакетів взяті з головного checkout після побайтового порівняння їхніх manifests і lockfiles. Код для перевірок узято із зазначеного worktree.
- Відтворено обидві помилки зібраного API. Окремі тимчасові перевірки підтвердили три випадки reviewer-core і два випадки e2e runner через підставний CLI. Перевірки не потребували моделі, ключів або живого GitHub API.
- Браузерні flows і Postgres integration не запускались. Docker socket був недоступний у цьому середовищі. Сценарії з race conditions у БД визначено трасуванням коду. У чеклісті записані перевірки, які мають відтворити їх перед зміною.

Застосовано [frontend-ui-architecture](../.claude/skills/frontend-ui-architecture/SKILL.md), [React](../.claude/skills/react-best-practices/SKILL.md), [Next.js](../.claude/skills/next-best-practices/SKILL.md), [React Testing Library](../.claude/skills/react-testing-library/SKILL.md), [Fastify](../.claude/skills/fastify-best-practices/SKILL.md), [Drizzle](../.claude/skills/drizzle-orm-patterns/SKILL.md), [PostgreSQL](../.claude/skills/postgresql-table-design/SKILL.md), [Zod](../.claude/skills/zod/SKILL.md), [TypeScript](../.claude/skills/typescript-expert/SKILL.md) та [Engineering Insights](../.claude/skills/engineering-insights/SKILL.md). `code-review-and-quality` і `planning-and-task-breakdown` використано для пріоритетів, залежностей, критеріїв приймання і контрольних точок.
