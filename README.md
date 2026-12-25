# Повод — сервер

API-сервер социального календаря **«Повод»**: пользователи, друзья, совместные события, чаты друзей и событий, вложения и real-time доставка через WebSocket.

Контракт API — единственный источник истины для сервера и клиента: [`../docs/API.md`](../docs/API.md). Сервер реализует его полностью: все эндпоинты, имена полей, статус-коды, правила доступа и формат WebSocket-сообщений.

---

## Возможности

- **Авторизация**: регистрация, вход, `GET /api/auth/me`; пароли хранятся только как bcrypt-хеш (10 раундов, лимит 72 байта UTF-8) и никогда не возвращаются; JWT (`{ sub, login }`, срок жизни из `JWT_EXPIRES_IN`); rate limit на `POST /api/auth/register` и `POST /api/auth/login` (`GET /api/auth/me` не ограничивается); за обратным прокси лимиты считаются по реальному IP клиента (`TRUST_PROXY`).
- **Пользователи**: поиск по имени/логину (регистронезависимая подстрока, включая кириллицу) с вычислением связи (`friend` / `outgoing` / `incoming` / `none`), редактирование профиля, загрузка аватара (JPEG/PNG/WebP/GIF, до 5 МБ).
- **Друзья**: заявки в транзакциях, авто-принятие встречной заявки, принятие только получателем, удаление дружбы/отмена/отклонение заявки любой из сторон; пара пользователей уникальна на уровне БД (защита от дублей при гонках).
- **События**: создание с приглашением только принятых друзей, список и карточка события, частичное редактирование со синхронизацией списка приглашённых (RSVP-статусы сохраняются), RSVP (`going` / `declined`), удаление события с каскадной очисткой чата события.
- **Чаты и сообщения**: комнаты `friend-<id>` и `event-<id>`, список чатов с последним сообщением и счётчиком непрочитанных, отметка о прочтении, история (последние 500 сообщений), отправка текста и/или вложения (до 20 МБ), загрузка вложений, выдача вложений только участникам комнаты.
- **Шифрование переписки (at rest)**: тексты сообщений в БД и файлы вложений на диске шифруются AES-256-GCM (ключ `DATA_ENCRYPTION_KEY`, случайный IV, аутентификация тега); API/WS возвращают расшифрованный контент только после проверки членства в комнате; legacy-данные без префикса шифрования читаются как есть.
- **Real-time (WebSocket `/ws`)**: присутствие Online/Offline для друзей, `message:new` всем участникам комнаты (включая отправителя), индикатор набора текста, `ping`/`pong`, ошибки только отправителю; защита от битых/огромных кадров (maxPayload 64 КБ), heartbeat ping/pong с закрытием «мёртвых» клиентов, сериализованные обновления presence.
- **Файлы**: аватары публично раздаются через `/static/<uuid>.<ext>` (только плоские имена, вложенные пути запрещены); вложения чатов лежат в `UPLOAD_DIR/chats/<chatId>/` зашифрованными и отдаются только через `GET /api/chats/:chatId/attachments/:filename` после проверки доступа; случайные имена (`randomUUID`), расширение строго из mime по allowlist, проверка соответствия типа вложения расширению при отправке, привязка вложения к чату, корректная кириллица в именах файлов.

## Стек

- **Node.js** ≥ 20, TypeScript 5, NestJS 10 (`@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `@nestjs/config`, `@nestjs/jwt`, `@nestjs/typeorm`, `@nestjs/throttler`)
- **TypeORM 0.3** + **better-sqlite3** (БД по умолчанию) или **pg** (PostgreSQL — опционально)
- **ws** — WebSocket на том же HTTP-сервере и порту
- **bcryptjs** (чистый JS, без нативной сборки), **class-validator** / **class-transformer**, **helmet**, **multer**
- **Тесты**: Jest 29 + ts-jest + supertest (e2e-тесты против реального приложения)

---

## Быстрый старт

Требуется Node.js 20+ (npm входит в комплект).

```powershell
npm install
Copy-Item .env.example .env   # macOS/Linux: cp .env.example .env
npm run start:dev
```

Сервер поднимется на `http://localhost:6600`:

- проверка живости: `GET http://localhost:6600/api/health` → `{ "status": "ok", "timestamp": "..." }`
- REST API: `http://localhost:6600/api/...`
- статика загрузок: `http://localhost:6600/static/<filename>`
- WebSocket: `ws://localhost:6600/ws?token=<jwt>`

При первом запуске автоматически создаются `data/` (файл SQLite `data/calendar.sqlite`) и `uploads/`.

Если `JWT_SECRET` не задан (пустой) в development/test, при старте генерируется случайный секрет на этот запуск и в лог пишется предупреждение — токены после перезапуска станут недействительны. Явно указанный в `.env` секрет используется как есть. Если не задан `DATA_ENCRYPTION_KEY`, в development/test используется детерминированный dev-ключ (с предупреждением в лог); в production ключ обязателен, иначе сервер не стартует.

Сгенерировать ключ шифрования: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

Продакшен-сборка:

```powershell
npm run build
npm run start:prod
```

---

## Переменные окружения

Все переменные читаются из `.env` (и `process.env`, который имеет приоритет). Значения по умолчанию подходят для локальной разработки. `.env` в git не попадает — коммитится только `.env.example`.

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `NODE_ENV` | `development` | Приводится к нижнему регистру; `production` включает строгую проверку `JWT_SECRET` |
| `PORT` | `6600` | Порт HTTP + WebSocket |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Разрешённые Origin для CORS (через запятую; `*` — разрешить все) |
| `TRUST_PROXY` | `1` | Express `trust proxy`: число доверенных прокси-хопов (0–10; `1` = один nginx, IP клиента из `X-Forwarded-For`); `0`/`false` — не доверять заголовку |
| `JWT_SECRET` | *(генерируется случайно на запуск в dev/test)* | Секрет подписи JWT. **В production обязателен**: ≥ 16 символов, не dev-значение, иначе сервер не стартует |
| `JWT_EXPIRES_IN` | `30d` | Время жизни токена; формат `^\d+(ms\|s\|m\|h\|d\|w\|y)?$` (например `30d`, `12h`, `3600`), проверяется на старте |
| `DATA_ENCRYPTION_KEY` | *(dev-ключ; в production обязателен)* | Ключ AES-256-GCM для шифрования переписки и вложений «в покое»: 64 hex-символа (рекомендуется), base64 32 байта или строка ≥ 32 символов. **В production обязателен сильный ключ**; без него история чатов не расшифруется |
| `DB_TYPE` | `sqlite` | `sqlite` (better-sqlite3) или `postgres` |
| `DB_PATH` | `./data/calendar.sqlite` | Путь к файлу SQLite; `:memory:` — БД в памяти (используется тестами) |
| `DB_SYNCHRONIZE` | `true` | Автосинхронизация схемы TypeORM |
| `POSTGRES_HOST` | `localhost` | Хост PostgreSQL (при `DB_TYPE=postgres`) |
| `POSTGRES_PORT` | `5432` | Порт PostgreSQL |
| `POSTGRES_USER` | `postgres` | Пользователь PostgreSQL |
| `POSTGRES_PASSWORD` | *(пусто)* | Пароль PostgreSQL |
| `POSTGRES_DB` | `calendar` | Имя базы |
| `UPLOAD_DIR` | `./uploads` | Директория для аватаров и вложений (создаётся автоматически) |
| `THROTTLE_TTL` | `60000` | Окно rate limit для `POST /api/auth/register` и `POST /api/auth/login`, мс |
| `THROTTLE_LIMIT` | `20` | Максимум запросов в окно на IP (с учётом `TRUST_PROXY`) для register/login |
| `WS_HEARTBEAT_INTERVAL_MS` | `30000` | Интервал серверных ping в WebSocket, мс (`0` — отключить heartbeat) |
| `WS_HEARTBEAT_TIMEOUT_MS` | `10000` | Сколько ждать pong на ping до принудительного закрытия соединения, мс |

При `NODE_ENV=production` и отсутствующем/слабом `JWT_SECRET` или `DATA_ENCRYPTION_KEY` приложение падает на старте с понятной ошибкой; невалидный `JWT_EXPIRES_IN`, `DATA_ENCRYPTION_KEY` или `TRUST_PROXY` тоже роняют старт. Никаких паролей, почтовых учёток или сертификатов в коде и репозитории нет.

---

## API — краткий обзор

Полное описание с телами запросов/ответов и правилами: [`../docs/API.md`](../docs/API.md).

| Группа | Эндпоинты |
| --- | --- |
| Health | `GET /api/health` (публичный) |
| Auth | `POST /api/auth/register` (201), `POST /api/auth/login` (200), `GET /api/auth/me` |
| Users | `GET /api/users/search?q=`, `PATCH /api/users/me`, `POST /api/users/me/avatar` (200; multipart, поле `avatar`) |
| Friends | `GET /api/friends`, `POST /api/friends/requests` (201), `POST /api/friends/requests/:id/accept` (200), `DELETE /api/friends/:id` |
| Events | `GET /api/events`, `GET /api/events/:id`, `POST /api/events` (201), `PATCH /api/events/:id`, `PUT /api/events/:id/rsvp`, `DELETE /api/events/:id` |
| Chats | `GET /api/chats`, `POST /api/chats/:chatId/read` (200), `GET /api/chats/:chatId/messages`, `GET /api/chats/:chatId/attachments/:filename` (бинарный файл, только участникам), `POST /api/chats/:chatId/attachment` (201, multipart, поле `file`), `POST /api/chats/:chatId/messages` (201) |

- Все эндпоинты, кроме `/api/health`, `/api/auth/register`, `/api/auth/login`, требуют `Authorization: Bearer <token>`. Публично доступна только статика аватаров `/static/<uuid>.<ext>` (плоские имена; вложенные пути запрещены).
- Формат ошибок — стандартный для Nest: `{ "statusCode": 400, "message": "Текст ошибки", "error": "Bad Request" }` (`message` может быть строкой или массивом строк валидации).
- Тела запросов проходят `ValidationPipe({ whitelist: true, transform: true })`: лишние поля отбрасываются.
- Даты и время событий хранятся строками (`YYYY-MM-DD`, `HH:mm`), все временные метки в ответах — ISO-8601.

---

## WebSocket — протокол

Подключение: `ws://<host>:<port>/ws?token=<jwt>` (тот же порт, что и REST).

- Невалидный/отсутствующий токен → сокет закрывается кодом **4401** без регистрации и без `ready`.
- Первый сокет пользователя: статус в БД становится `Online`, всем принятым друзьям, у которых есть активные сокеты, уходит `presence`; затем этому сокету — `ready`.
- Последний сокет закрылся: статус `Offline` в БД и `presence` друзьям.
- Обновления `presence` для одного пользователя сериализуются очередью и всегда соответствуют фактическому числу его сокетов — быстрые connect/disconnect не инвертируют Online/Offline.
- Несколько сокетов на пользователя поддерживаются; `typing` не отправляется собственным сокетам отправителя, имя в `typing` берётся из БД (актуальное после `PATCH /users/me`).
- После рестарта сервера все статусы сбрасываются в `Offline`.
- Устойчивость: обработчики `error`/`close`/`message`/`pong` вешаются синхронно до любых `await`; `maxPayload` — 64 КБ на кадр; сервер каждые `WS_HEARTBEAT_INTERVAL_MS` шлёт `ping` и закрывает соединение, не ответившее `pong` за `WS_HEARTBEAT_TIMEOUT_MS` (таймеры очищаются при остановке).
- Если `message:send` не проходит проверку доступа/валидацию (включая NUL-символы и несоответствие типа вложения), `error` с тем же `requestId` получает только отправитель.

Клиент → сервер:

```jsonc
{ "type": "message:send", "chatId": "friend-3", "text": "Привет", "attachment": { "url": "/api/chats/friend-3/attachments/<uuid>.png", "type": "image", "name": "x.png" }, "requestId": "c1" }
{ "type": "typing", "chatId": "friend-3" }
{ "type": "ping" }
```

Сервер → клиент:

```jsonc
{ "type": "ready", "user": { "id": 1, "name": "Аня" } }
{ "type": "message:new", "chatId": "friend-3", "message": { /* MessageView */ } }
{ "type": "typing", "chatId": "friend-3", "userId": 2, "name": "Аня" }
{ "type": "presence", "userId": 2, "status": "Online" }   // или "Offline"
{ "type": "error", "requestId": "c1", "message": "Нет доступа к чату" }
{ "type": "pong" }
```

- `message:send` использует ту же проверку доступа и валидацию, что и `POST /api/chats/:chatId/messages`; при ошибке `error` с тем же `requestId` получает только отправитель.
- `message:new` рассылается всем участникам комнаты (включая сокеты отправителя). REST-отправка сообщения тоже вызывает эту рассылку.
- Битый JSON и неизвестные типы сообщений молча игнорируются.

---

## Файлы и статика

- Аватар: `POST /api/users/me/avatar`, поле `avatar`, только `image/jpeg`, `image/png`, `image/webp`, `image/gif`, до 5 МБ → `user.img = '/static/<uuid>.<ext>'`.
- Вложения: `POST /api/chats/:chatId/attachment`, поле `file`, до 20 МБ; изображения (без SVG), `video/*`, `audio/*`, PDF, `text/plain`, zip, doc/docx/xlsx/pptx, `application/octet-stream`.
- Доступ к комнате проверяется **до** сохранения файла на диск.
- Имя файла на диске — `randomUUID()` + расширение, выводимое **только из mime** по строгому allowlist (`jpeg→jpg`, `png`, `webp`, `gif`, `pdf→pdf`, `text/plain→txt`, `zip→zip`, `doc`, `docx`, `xlsx`, `pptx`, `octet-stream→bin`, для `video/*`/`audio/*` — безопасные расширения или `bin`). Оригинальное имя клиента на диск не влияет: `.shtml`, `.svgz`, `.xsl`, `.html`, `.svg`, `.js` и т.п. физически не могут оказаться в имени файла.
- Расширение из имени на диске всегда допустимо для типа вложения; при отправке сообщения (REST и WS) сервер проверяет, что заявленный `attachment.type` соответствует расширению файла (`image` → jpg/jpeg/png/webp/gif, `video` → mp4/webm/mov/avi/mkv/…, `audio` → mp3/wav/ogg/webm/m4a/aac/opus/flac/…, `file` → pdf/txt/zip/doc/docx/xls/xlsx/pptx/bin/…), иначе `400 «Тип файла не соответствует вложению»`.
- Вложения чатов хранятся в `UPLOAD_DIR/chats/<chatId>/` и **шифруются на диске потоково** (AES-256-GCM: `[MAGIC POVODENC][IV][ciphertext][TAG]`) — открытого файла на диске не остаётся. При отправке `attachment.url` должен иметь вид `/api/chats/<chatId>/attachments/<uuid>.<ext>` и относиться **к этому же чату**; файл обязан существовать в каталоге этого чата (переиспользовать чужое вложение нельзя).
- Вложения отдаются только авторизованным участникам комнаты: `GET /api/chats/:chatId/attachments/:filename` (аноним → 401, чужая комната → 403, нет файла → 404); сервер расшифровывает файл и выставляет `Content-Type` (для `.webm/.ogg` учитывается `?kind=audio|video|image|file`), `Content-Length`, `Cache-Control: private, max-age=3600`, `X-Content-Type-Options: nosniff`.
- `/static/` отдаёт только аватары (`<uuid>.<ext>` в корне `UPLOAD_DIR`); middleware в `bootstrap.ts` отклоняет вложенные пути (`/static/chats/...`, `..`, `%`, `\`) кодом 404 — вложения чатов через публичную статику недоступны.
- Тексты сообщений хранятся в БД зашифрованными: `enc:v1:<iv>:<tag>:<ciphertext>` (AES-256-GCM, `DATA_ENCRYPTION_KEY`); расшифровка выполняется при формировании `MessageView` для API/WS. Legacy-строки без префикса читаются как есть.
- Отображаемое имя вложения (`attachment.name`) декодируется из latin1 в UTF-8 (кириллица не превращается в mojibake), очищается от управляющих символов/NUL/пути и обрезается до 255 символов.
- При замене аватара прежний файл из `UPLOAD_DIR` удаляется (если он отличался от нового; ошибки удаления игнорируются).
- Ошибки загрузки: неподходящий mime → `400`, превышение размера → `413`, неверное поле → `400`, битый multipart/ошибки busboy → `400 «Ошибка загрузки файла»` (частично записанный файл удаляется).

---

## Тесты

```powershell
npm test          # jest --runInBand: все спеки (e2e + unit)
npm run test:e2e  # только e2e-спеки (test/jest-e2e.json)
```

Каждый тестовый файл поднимает настоящее приложение Nest (тот же `configureApp`, что и `main.ts`) на случайном порту:

- `DB_PATH=:memory:` (SQLite в памяти, отдельная БД на файл теста);
- `UPLOAD_DIR` — временная папка в `os.tmpdir()` (удаляется после тестов);
- `JWT_SECRET=test-secret`, `DATA_ENCRYPTION_KEY` (тестовый 64-hex ключ), `THROTTLE_LIMIT=100000` (чтобы обычные e2e не упирались в rate limit; отдельный файл `auth-throttle-proxy` поднимает свой инстанс с лимитом 2/мин);
- `TRUST_PROXY=1`, ускоренный WebSocket-heartbeat (`WS_HEARTBEAT_INTERVAL_MS=500`, `WS_HEARTBEAT_TIMEOUT_MS=1500`), чтобы проверять закрытие «молчащих» клиентов без долгих ожиданий;
- окружение задаётся в `test/setup-env.ts` до импорта `AppModule`.

Покрытие:

| Файл | Что проверяет |
| --- | --- |
| `test/crypto.spec.ts` | AES-256-GCM для текста и файлов: уникальный IV, расшифровка, legacy plaintext, повреждённый шифротекст/чужой ключ → ошибка, разбор `DATA_ENCRYPTION_KEY` (hex/base64/пароль) |
| `test/env.spec.ts` | Валидация env (случайный dev-секрет при отсутствии `JWT_SECRET`, явный секрет, production-проверки `JWT_SECRET` и `DATA_ENCRYPTION_KEY`, `JWT_EXPIRES_IN`, `TRUST_PROXY`, heartbeat, `NODE_ENV`), календарные даты, allowlist расширений из mime (активные расширения не попадают на диск), соответствие типа и расширения, декодирование кириллицы и санитизация имён |
| `test/auth.e2e-spec.ts` | Регистрация (201), дубликаты (409), вход (200/401), `/auth/me`, отсутствие пароля в ответах, bcrypt-хеш в БД, JWT payload, health, 401 без токена, bcrypt-лимит 72 байта UTF-8, NUL-символы в полях → 400 |
| `test/auth-throttle-proxy.e2e-spec.ts` | Отдельный инстанс с лимитом 2/мин: throttler на register/login, учёт реального IP из `X-Forwarded-For` (`TRUST_PROXY=1`), `/auth/me` не ограничивается даже после исчерпания лимитов |
| `test/users.e2e-spec.ts` | `PATCH /users/me` (+ NUL → 400), поиск по кириллице и логину, `relation`, лимит 20 и сортировка, аватар (валидный PNG, статика, 400/413), удаление прежнего аватара, расширение из mime, битый multipart → 400 без orphan-файлов |
| `test/friends.e2e-spec.ts` | Заявки, дубликаты/self (400/409/404), авто-принятие, принятие только получателем, направления, удаление обеими сторонами, id вне int32 → 400, уникальный индекс пары в БД, конкурентные заявки/встречные заявки/принятия |
| `test/events.e2e-spec.ts` | Создание (только друзья), сортировка списка, доступ, `myStatus`, PATCH и синхронизация участников с сохранением RSVP, валидации дат/времени/цвета/имени, RSVP, удаление и каскад (сообщения и read-state), id вне int32 в path и `inviteeIds`, NUL в названии/описании → 400 |
| `test/chats.e2e-spec.ts` | Список чатов и `unread`, отметка о прочтении (включая конкурентные `markRead` и не-регрессию `lastReadMessageId`), доступ (403/404, огромные id → 404), отправка/валидация сообщений (включая NUL), последние 500 сообщений, шифрование текста в БД (`enc:v1:`) и чтение legacy, загрузка вложений и их типы, шифрование файла на диске, выдача вложения участнику (200) / анониму (401) / постороннему (403), недоступность через `/static`, привязка вложения к чату, активные расширения не попадают на диск, кириллица и длинные имена, несоответствие типа вложения → 400, битый multipart → 400 с очисткой, 400/413, проверка доступа до сохранения файла |
| `test/realtime.e2e-spec.ts` | Handshake и 4401, `ready`, `presence` Online/Offline только друзьям, сериализация presence при быстрых connect/disconnect, `ping`/`pong`, `message:send` и `message:new` обоим участникам, REST→WS рассылка, ошибки только отправителю, `typing` (включая актуальное имя после PATCH), несколько сокетов, NUL в сообщении, heartbeat-закрытие «молчащего» клиента, битые/огромные кадры и обрыв TCP не роняют сервер |

---

## Структура проекта

```
server/
├── src/
│   ├── main.ts                  # bootstrap: NestFactory, configureApp, listen, enableShutdownHooks
│   ├── bootstrap.ts             # единая настройка приложения (helmet, CORS, статика, prefix, ValidationPipe, WS attach)
│   ├── app.module.ts            # ConfigModule, ThrottlerModule, TypeOrmModule, фиче-модули, HealthController
│   ├── config/
│   │   ├── env.validation.ts    # валидация/нормализация env, проверка JWT_SECRET в production
│   │   └── typeorm.config.ts    # фабрика TypeORM (better-sqlite3 | postgres)
│   ├── common/
│   │   ├── constants.ts         # MAX_INT32, WS_MAX_PAYLOAD, heartbeat/bcrypt лимиты
│   │   ├── crypto.ts            # AES-256-GCM для текста сообщений и файлов вложений, разбор/проверка ключа
│   │   ├── db-errors.ts         # isUniqueViolation (SQLite/PostgreSQL)
│   │   ├── types.ts             # enum'ы и view-типы контракта
│   │   ├── mappers.ts           # сущности → JSON-формы контракта (без password/лишних полей)
│   │   ├── paths.ts             # UPLOAD_DIR, DB_PATH, создание директорий
│   │   ├── uploads.ts           # mime/allowlist расширений, multer-хранилище с очисткой, декодирование имён, ошибки (413/400)
│   │   ├── decorators/current-user.decorator.ts
│   │   ├── guards/jwt-auth.guard.ts
│   │   ├── interceptors/        # MulterSingleInterceptor, AvatarUploadInterceptor
│   │   ├── pipes/parse-id.pipe.ts
│   │   └── validators/          # is-calendar-date, no-nul, max-utf8-bytes
│   ├── entities/                # UserEntity, FriendshipEntity (+userLow/userHigh unique), EventEntity, EventParticipantEntity, MessageEntity, ChatReadEntity
│   ├── auth/                    # AuthModule/Controller/Service, DTO регистрации и входа
│   ├── users/                   # UsersModule/Controller/Service, DTO PATCH /me
│   ├── friends/                 # FriendsModule/Controller/Service
│   ├── events/                  # EventsModule/Controller/Service, DTO события и RSVP
│   ├── chats/                   # ChatsModule/Controller/Service (доступ к комнатам, список, read, история, вложение)
│   ├── messages/                # MessagesModule/Controller/Service (единая отправка сообщений для REST и WS)
│   ├── realtime/                # RealtimeModule/Service (WebSocketServer на /ws, presence, broadcast)
│   └── health/health.controller.ts
├── test/                        # setup-env.ts, utils.ts и e2e-спеки
├── docs/                        # (вне server/) контракт API: ../docs/API.md
├── .env.example                 # шаблон окружения (без секретов)
├── jest.config.js               # конфиг Jest для npm test
├── nest-cli.json / tsconfig*.json
└── package.json
```

Поток зависимостей: `AuthModule` (JWT) → `UsersModule`, `FriendsModule`, `EventsModule`, `ChatsModule`; `MessagesModule` использует `ChatsModule` и `RealtimeModule` (через `forwardRef`), `RealtimeModule` использует `MessagesService`, `ChatsService`, `FriendsService`, `UsersService`, `JwtService`. Цикла провайдеров нет.

---

## Безопасность

- **Пароли**: `bcryptjs`, 10 раундов; пароли длиннее 72 байт UTF-8 отклоняются (400 при регистрации, 401 при входе) — bcrypt не обрезает пароль незаметно; колонка `password` имеет `select: false` и дополнительно не выбирается; мапперы собирают ответы только из разрешённых полей (`UserPublic`, `Me`, и т.д.), поэтому хеш/`email` не утекают в публичные представления.
- **JWT**: `JwtAuthGuard` проверяет подпись и срок; в `req.user` кладётся только `{ id, login }`, свежие данные пользователя сервисы читают из БД. WebSocket проверяет токен при handshake и закрывает соединение кодом 4401 при ошибке. Без явного `JWT_SECRET` в dev/test генерируется случайный секрет на запуск (публично известный `dev-secret-change-me` не используется); в production слабый/отсутствующий секрет роняет старт. `JWT_EXPIRES_IN` валидируется по формату на старте.
- **Rate limiting**: `@nestjs/throttler` только на `POST /api/auth/register` и `POST /api/auth/login` (`GET /api/auth/me` не ограничивается), лимиты из `THROTTLE_TTL`/`THROTTLE_LIMIT` (по умолчанию 20 запросов/мин на IP). За nginx `TRUST_PROXY=1` (по умолчанию) позволяет Express брать реальный IP клиента из `X-Forwarded-For`, чтобы лимит не был общим на всех пользователей прокси.
- **Валидация**: глобальный `ValidationPipe` с `whitelist: true` и явные проверки бизнес-правил (реальные календарные даты, `endTime > startTime`, допустимые статусы, цвета и т.п.). Все id в path и теле ограничены диапазоном int32 `1..2147483647` (кастомный `ParseIdPipe`, `@Max`), поэтому огромные id дают 400/404 без обращения к БД и без риска переполнения int4 в PostgreSQL. Строковые поля, попадающие в БД, запрещают символ NUL (`\u0000`) → 400 (важно для PostgreSQL).
- **Дружбы и read-state**: заявки и принятие выполняются в транзакциях; уникальный индекс `(userLow, userHigh)` не даёт создать две связи на одну пару даже при гонке (SQLite- и PostgreSQL-совместимо, колонки nullable для синхронизации существующих БД); `markRead` — атомарный `INSERT ... ON CONFLICT DO UPDATE` с `MAX(старое, новое)`, поэтому параллельные вызовы не падают и не откатывают `lastReadMessageId`.
- **Шифрование переписки (at rest)**: текст сообщений в БД и файлы вложений на диске шифруются AES-256-GCM с ключом `DATA_ENCRYPTION_KEY` (случайный 96-битный IV на запись, проверка тега при расшифровке). В production ключ обязателен и валидируется на старте; в dev/test без ключа используется детерминированный dev-ключ с предупреждением. Старые незашифрованные сообщения/файлы читаются для обратной совместимости. Без ключа зашифрованные данные не восстановить — храните его в секретах и бэкапах.
- **Доступ к чатам и вложениям**: каждый эндпоинт чатов/сообщений/вложений проверяет членство в комнате через `ChatsService.assertAccess` (принятая дружба или участие в событии); аноним получает 401 от guard, посторонний — 403. Вложения чатов не отдаются публичной статикой `/static` (только аватары), их URL привязан к чату и не может быть переиспользован в другой комнате; `GET /api/chats/:chatId/attachments/:filename` расшифровывает файл только после проверки доступа. Профиль меняется только через `/api/users/me` (`whitelist: true` отбрасывает id/login/email/password/status), эндпоинтов управления чужими профилями нет.
- **Загрузки**: белые списки mime, лимиты размера (5 МБ / 20 МБ), случайные имена файлов, расширение строго из mime по allowlist (никаких `.html/.svg/.js/.shtml/...` на диске), проверка существования файла и защита от path traversal, проверка доступа к чату до записи файла, проверка соответствия `attachment.type` расширению при отправке и принадлежности вложения чату, удаление прежнего аватара, очистка частично записанных файлов при ошибках парсинга multipart (ошибки busboy → 400, не 500).
- **HTTP**: `helmet` (CSP отключён для API, `Cross-Origin-Resource-Policy: cross-origin` для картинок), CORS только для `CLIENT_ORIGIN`.
- **Секреты**: в репозитории нет паролей, SMTP-учёток и сертификатов; `.env` в `.gitignore`; production требует сильный `JWT_SECRET` и `DATA_ENCRYPTION_KEY`.
- **WS**: никаких SQL-запросов из пользовательского ввода; рассылки идут только участникам комнаты (проверка через `ChatsService.assertAccess`), presence — только принятым друзьям. Обработчики сокета вешаются синхронно до любых `await`, `maxPayload` 64 КБ, heartbeat закрывает неответивших клиентов, presence-обновления сериализованы по пользователю.

---

## PostgreSQL (опционально)

По умолчанию используется SQLite, отдельная СУБД не нужна. Для PostgreSQL установите `DB_TYPE=postgres` и параметры подключения:

```dotenv
DB_TYPE=postgres
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_USER=postgres
POSTGRES_PASSWORD=your-password
POSTGRES_DB=calendar
DB_SYNCHRONIZE=true
```

Сущности переносимы между SQLite и PostgreSQL (только `varchar`/`int`/`text`/date-колонки TypeORM, даты и время событий — строки, никаких PG-only типов). Драйвер `pg` уже в зависимостях. Схема создаётся через `synchronize` (для production рекомендуется `DB_SYNCHRONIZE=false` и миграции).

---

## Production-заметки

- Задайте `NODE_ENV=production`, надёжный `JWT_SECRET` (≥ 16 символов) и `DATA_ENCRYPTION_KEY` (64 hex-символа) — иначе сервер не запустится. Ключ шифрования храните в секретах и бэкапах: без него переписка и вложения не расшифруются.
- `TRUST_PROXY=1` (по умолчанию) рассчитан на один nginx перед приложением; если инстансов прокси больше/меньше — укажите число хопов, а при прямом доступе клиентов к Node без прокси установите `TRUST_PROXY=0`, чтобы нельзя было подделать IP через `X-Forwarded-For`.
- `npm run build && npm run start:prod` (запускает `node dist/main`).
- `UPLOAD_DIR` стоит вынести на постоянный диск/volume и раздавать через тот же сервер (или проксировать `/static/` и `/ws` через nginx).
- WebSocket работает на том же порту и пути `/ws`; при использовании reverse proxy включите проброс `Upgrade`/`Connection` для `/ws`, а `proxy_read_timeout` держите больше `WS_HEARTBEAT_INTERVAL_MS` (по умолчанию 30 с).
- Rate limit и presence хранятся в памяти процесса — для нескольких инстансов нужен общий стор (Redis и т.п.).
- `data/`, `uploads/`, `.env`, `dist/`, `coverage/`, `*.sqlite` исключены из git.

---

## Известные особенности реализации

- `POST /api/users/me/avatar` и `POST /api/chats/:chatId/read` отвечают `200 OK` (в контракте статус для них не зафиксирован; для остальных эндпоинтов статусы соответствуют таблицам контракта).
- При `PATCH /api/events/:id` проверяются как друзья только **новые** приглашённые; уже добавленные участники сохраняются, даже если дружба с ними была удалена после приглашения (формулировка контракта «New invitees must be accepted friends»).
- MIME-тип загружаемого файла определяется по заголовку multipart-запроса (без анализа содержимого); для аватаров и вложений действуют белые списки, расширение на диске всегда выводится из mime по allowlist, а раздача идёт с `X-Content-Type-Options: nosniff`. Тип вложения при отправке дополнительно сверяется с расширением файла на диске.
- Сортировка чатов при равном `updatedAt` (SQLite хранит время с точностью до секунды) детерминированно разрешается по `id` комнаты. Активность по всем комнатам в `GET /api/chats` загружается пакетно (без запросов на каждую комнату); поиск пользователей читает из БД только необходимые колонки.
- В существующей БД колонки `friendships.userLow`/`userHigh` добавляются при `synchronize` как nullable (старые строки получают `NULL` и не конфликтуют в уникальном индексе); новые заявки всегда заполняют пару.
- Heartbeat WebSocket можно отключить (`WS_HEARTBEAT_INTERVAL_MS=0`), если ping/pong не нужен.
