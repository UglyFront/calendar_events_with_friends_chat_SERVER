#!/usr/bin/env node
/**
 * Наполняет локальный сервер «Повода» демо-данными:
 * 4 пользователя, дружба, заявка в друзья, события с RSVP и чаты с сообщениями.
 *
 * Запуск (при поднятом сервере):
 *   npm run seed:demo
 *   API_URL=http://localhost:6600 npm run seed:demo
 *
 * Скрипт идемпотентный: повторный запуск не создаёт дубликаты.
 * Все демо-аккаунты используют пароль `secret123`.
 */
const API_URL = (process.env.API_URL || 'http://localhost:6600').replace(/\/$/, '');
const PASSWORD = 'secret123';

const USERS = {
  anya: { name: 'Аня Смирнова', login: 'anya', email: 'anya@povod.app', statusText: 'Всегда за спонтанные планы' },
  boris: { name: 'Борис Петров', login: 'boris', email: 'boris@povod.app', statusText: 'Кофе и настолки' },
  vika: { name: 'Вика Орлова', login: 'vika', email: 'vika@povod.app', statusText: 'Ищу повод выбраться из дома' },
  maks: { name: 'Максим Лебедев', login: 'maks', email: 'maks@povod.app', statusText: 'Новичок в компании' },
};

const tokens = {};
const ids = {};

function pad(value) {
  return String(value).padStart(2, '0');
}

function isoDate(offsetDays) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function api(path, { method = 'GET', token, body, formData } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (formData) payload = formData;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${API_URL}/api${path}`, { method, headers, body: payload });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    const message = data && typeof data === 'object' && data.message ? data.message : text;
    const error = new Error(`${method} ${path} → ${response.status}: ${Array.isArray(message) ? message[0] : message}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function waitForServer() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await api('/health');
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error(`Сервер недоступен по адресу ${API_URL}. Запустите его командой npm run start:dev в папке server.`);
}

async function ensureUsers() {
  for (const [key, user] of Object.entries(USERS)) {
    let data;
    try {
      data = await api('/auth/register', {
        method: 'POST',
        body: { ...user, password: PASSWORD },
      });
    } catch (error) {
      if (error.status !== 409 && error.status !== 400) throw error;
      data = await api('/auth/login', {
        method: 'POST',
        body: { login: user.login, password: PASSWORD },
      });
    }
    tokens[key] = data.token;
    ids[key] = data.user.id;
    console.log(`  ✓ ${user.name} (@${user.login}, id=${data.user.id})`);

    try {
      await api('/users/me', { method: 'PATCH', token: tokens[key], body: { statusText: user.statusText } });
    } catch {
      /* статус — не критично */
    }
  }
  if (new Set(Object.values(ids)).size !== Object.keys(USERS).length) {
    throw new Error('Демо-логины заняты другими пользователями с другими id — проверьте базу.');
  }
}

async function getFriends(key) {
  const { friends } = await api('/friends', { token: tokens[key] });
  return friends;
}

/** Гарантирует принятую дружбу между a и b. Возвращает id дружбы. */
async function ensureFriendship(a, b) {
  const listA = await getFriends(a);
  const existing = listA.find((item) => item.friend.id === ids[b]);

  if (existing?.status === 'accepted') return existing.id;

  if (existing?.status === 'pending') {
    if (existing.direction === 'incoming') {
      const { friendship } = await api(`/friends/requests/${existing.id}/accept`, { method: 'POST', token: tokens[a] });
      return friendship.id;
    }
    const { friendship } = await api(`/friends/requests/${existing.id}/accept`, { method: 'POST', token: tokens[b] });
    return friendship.id;
  }

  const { friendship } = await api('/friends/requests', {
    method: 'POST',
    token: tokens[a],
    body: { userId: ids[b] },
  });
  if (friendship.status === 'accepted') return friendship.id;

  const accepted = await api(`/friends/requests/${friendship.id}/accept`, {
    method: 'POST',
    token: tokens[b],
  });
  return accepted.friendship.id;
}

async function ensureIncomingRequest(from, to) {
  const listTo = await getFriends(to);
  if (listTo.some((item) => item.friend.id === ids[from])) return; // уже есть какая-то связь
  await api('/friends/requests', { method: 'POST', token: tokens[from], body: { userId: ids[to] } });
}

async function ensureEvent(ownerKey, input) {
  const { events } = await api('/events', { token: tokens[ownerKey] });
  const existing = events.find((event) => event.name === input.name && event.date === input.date);
  if (existing) return { event: existing, created: false };

  const { event } = await api('/events', { method: 'POST', token: tokens[ownerKey], body: input });
  return { event, created: true };
}

async function setRsvp(key, eventId, status) {
  try {
    await api(`/events/${eventId}/rsvp`, { method: 'PUT', token: tokens[key], body: { status } });
  } catch (error) {
    console.warn(`  ! не удалось поставить RSVP ${status} для ${key}: ${error.message}`);
  }
}

/** Короткая синтезированная «голосовая заметка» (WAV) для демонстрации кастомного плеера. */
function buildVoiceWav(seconds = 1.4, sampleRate = 8000, frequency = 392) {
  const samples = Math.floor(seconds * sampleRate);
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.min(1, t * 12) * Math.min(1, (seconds - t) * 8) * (0.55 + 0.45 * Math.sin(t * 9));
    const value =
      Math.sin(2 * Math.PI * frequency * t) * 0.55 + Math.sin(2 * Math.PI * frequency * 1.5 * t) * 0.25;
    buffer.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(value * envelope * 14000))), 44 + i * 2);
  }
  return buffer;
}

async function ensureVoiceNote(chatId, fromKey) {
  const { messages } = await api(`/chats/${encodeURIComponent(chatId)}/messages`, { token: tokens[fromKey] });
  if (messages.some((message) => message.fileType === 'audio')) return false;

  const formData = new FormData();
  formData.append('file', new Blob([buildVoiceWav()], { type: 'audio/wav' }), 'voice-demo-1s.wav');
  const { attachment } = await api(`/chats/${encodeURIComponent(chatId)}/attachment`, {
    method: 'POST',
    token: tokens[fromKey],
    formData,
  });
  await api(`/chats/${encodeURIComponent(chatId)}/messages`, {
    method: 'POST',
    token: tokens[fromKey],
    body: { attachment: { url: attachment.url, type: attachment.type, name: attachment.name } },
  });
  return true;
}

async function ensureMessages(chatId, entries, readers = []) {
  const { messages } = await api(`/chats/${encodeURIComponent(chatId)}/messages`, { token: tokens[entries[0].from] });
  if (messages.length > 0) return false;

  for (const entry of entries) {
    await api(`/chats/${encodeURIComponent(chatId)}/messages`, {
      method: 'POST',
      token: tokens[entry.from],
      body: { text: entry.text },
    });
  }
  for (const reader of readers) {
    await api(`/chats/${encodeURIComponent(chatId)}/read`, { method: 'POST', token: tokens[reader] });
  }
  return true;
}

async function findChat(key, predicate) {
  const { chats } = await api('/chats', { token: tokens[key] });
  return chats.find(predicate) || null;
}

async function main() {
  console.log(`\nПовод · демо-данные → ${API_URL}\n`);
  await waitForServer();

  console.log('Пользователи:');
  await ensureUsers();

  console.log('\nДружба:');
  const fAnyaBoris = await ensureFriendship('anya', 'boris');
  const fAnyaVika = await ensureFriendship('anya', 'vika');
  const fBorisVika = await ensureFriendship('boris', 'vika');
  await ensureIncomingRequest('maks', 'anya');
  console.log('  ✓ Аня ↔ Борис, Аня ↔ Вика, Борис ↔ Вика — друзья');
  console.log('  ✓ Максим отправил заявку Ане');

  console.log('\nСобытия:');

  // 1. Ужин с друзьями — завтра, организатор Аня
  const dinner = await ensureEvent('anya', {
    name: 'Ужин с друзьями',
    description: 'Собираемся в «Марселе» на набережной. Забронировала столик на 19:00 — приходите голодными!',
    date: isoDate(1),
    startTime: '19:00',
    endTime: '21:00',
    color: '#FF5A2D',
    inviteeIds: [ids.boris, ids.vika],
  });
  await setRsvp('boris', dinner.event.id, 'going');
  console.log(`  ${dinner.created ? '+' : '='} Ужин с друзьями (завтра, 19:00)`);

  // 2. Настолки в субботу — через 3 дня, организатор Борис (Аня ещё не ответила)
  const games = await ensureEvent('boris', {
    name: 'Настолки в субботу',
    description: '«Каркассон», «Кодовые имена» и что-нибудь новенькое. Чай и печенье с меня.',
    date: isoDate(3),
    startTime: '18:00',
    endTime: '22:00',
    color: '#3D3AE8',
    inviteeIds: [ids.anya, ids.vika],
  });
  await setRsvp('vika', games.event.id, 'going');
  console.log(`  ${games.created ? '+' : '='} Настолки в субботу (+3 дня, 18:00)`);

  // 3. Кофе и прогулка — через 5 дней, организатор Вика
  const walk = await ensureEvent('vika', {
    name: 'Кофе и прогулка',
    description: 'Берём стаканчики кофе и идём гулять по парку. Обещают солнце!',
    date: isoDate(5),
    startTime: '11:00',
    endTime: '13:00',
    color: '#1F9D6B',
    inviteeIds: [ids.anya, ids.boris],
  });
  await setRsvp('anya', walk.event.id, 'going');
  await setRsvp('boris', walk.event.id, 'declined');
  console.log(`  ${walk.created ? '+' : '='} Кофе и прогулка (+5 дней, 11:00)`);

  // 4. Кино и попкорн — через 7 дней, организатор Аня
  const cinema = await ensureEvent('anya', {
    name: 'Кино и попкорн',
    description: 'Выбираем фильм вместе в чате события. Начало в 20:00, билеты беру на всех.',
    date: isoDate(7),
    startTime: '20:00',
    endTime: '22:30',
    color: '#2C8FD9',
    inviteeIds: [ids.boris, ids.vika],
  });
  console.log(`  ${cinema.created ? '+' : '='} Кино и попкорн (+7 дней, 20:00)`);

  // 5. Прошедшее событие — вчера
  const past = await ensureEvent('anya', {
    name: 'Кино в четверг',
    description: 'Посмотрели новинку, обсудили за чаем. Было шумно, но весело.',
    date: isoDate(-1),
    startTime: '20:00',
    endTime: '22:30',
    color: '#5B564C',
    inviteeIds: [ids.boris, ids.vika],
  });
  await setRsvp('boris', past.event.id, 'going');
  await setRsvp('vika', past.event.id, 'going');
  console.log(`  ${past.created ? '+' : '='} Кино в четверг (вчера, 20:00)`);

  console.log('\nЧаты и сообщения:');

  // Личный чат Аня ↔ Борис: Борис прочитал, у Ани остаётся 1 непрочитанное
  const friendAnyaBoris = `friend-${fAnyaBoris}`;
  await ensureMessages(
    friendAnyaBoris,
    [
      { from: 'anya', text: 'Привет! Ты свободен завтра вечером?' },
      { from: 'boris', text: 'Да, а что задумала? 😉' },
      { from: 'anya', text: 'Позову всех на ужин — смотри календарь!' },
      { from: 'boris', text: 'Уже вижу приглашение, я в деле!' },
    ],
    ['boris'],
  );
  console.log('  ✓ Аня ↔ Борис (у Ани 2 непрочитанных)');
  if (await ensureVoiceNote(friendAnyaBoris, 'boris')) {
    console.log('  ✓ Голосовое сообщение от Бориса (для кастомного аудиоплеера)');
  }

  // Личный чат Аня ↔ Вика: одно непрочитанное у Ани
  const friendAnyaVika = `friend-${fAnyaVika}`;
  await ensureMessages(
    friendAnyaVika,
    [
      { from: 'vika', text: 'Привет! Ты уже видела приглашение на настолки?' },
    ],
    ['vika'],
  );
  console.log('  ✓ Аня ↔ Вика (у Ани 1 непрочитанное)');

  // Личный чат Борис ↔ Вика
  const friendBorisVika = `friend-${fBorisVika}`;
  await ensureMessages(
    friendBorisVika,
    [
      { from: 'boris', text: 'Привет! Ты принесёшь «Кодовые имена» в субботу?' },
      { from: 'vika', text: 'Да, уже в сумке!' },
    ],
    ['boris', 'vika'],
  );
  console.log('  ✓ Борис ↔ Вика');

  // Чат события «Ужин с друзьями»: у Вики будут непрочитанные
  await ensureMessages(
    `event-${dinner.event.id}`,
    [
      { from: 'anya', text: 'Забронировала столик на 19:00 🍕' },
      { from: 'boris', text: 'Отлично, буду вовремя!' },
      { from: 'anya', text: 'Не забудьте хорошее настроение' },
    ],
    ['anya', 'boris'],
  );
  console.log('  ✓ Чат события «Ужин с друзьями»');

  // Чат события «Настолки в субботу»
  await ensureMessages(
    `event-${games.event.id}`,
    [
      { from: 'boris', text: 'Встречаемся у меня, приносите любимые игры' },
      { from: 'vika', text: 'Я принесу «Кодовые имена»!' },
    ],
    ['boris', 'vika'],
  );
  console.log('  ✓ Чат события «Настолки в субботу»');

  // Чат события «Кофе и прогулка»
  await ensureMessages(
    `event-${walk.event.id}`,
    [
      { from: 'vika', text: 'Погода обещает быть классной ☀️' },
      { from: 'anya', text: 'Я в деле!' },
    ],
    ['vika', 'anya'],
  );
  console.log('  ✓ Чат события «Кофе и прогулка»');

  console.log('\nГотово! Демо-аккаунты (пароль у всех одинаковый):\n');
  for (const user of Object.values(USERS)) {
    console.log(`  ${user.login.padEnd(6)} / ${PASSWORD}   — ${user.name}`);
  }
  console.log('');
}

main().catch((error) => {
  console.error('\nОшибка seed-скрипта:', error.message);
  process.exit(1);
});
