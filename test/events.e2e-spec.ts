import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ChatReadEntity } from '../src/entities/chat-read.entity';
import { EventParticipantEntity } from '../src/entities/event-participant.entity';
import { MessageEntity } from '../src/entities/message.entity';
import {
  bearer,
  closeTestApp,
  createEvent,
  createTestApp,
  http,
  makeFriends,
  registerUser,
  RegisteredUser,
} from './utils';

describe('Events (e2e)', () => {
  let app: INestApplication;
  let owner: RegisteredUser;
  let friendA: RegisteredUser;
  let friendB: RegisteredUser;
  let friendC: RegisteredUser;
  let friendD: RegisteredUser;
  let stranger: RegisteredUser;
  let friendshipOwnerD: number;
  let birthdayEventId: number;

  beforeAll(async () => {
    app = await createTestApp();
    owner = await registerUser(app, { name: 'Организатор' });
    friendA = await registerUser(app, { name: 'Друг Анна' });
    friendB = await registerUser(app, { name: 'Друг Борис' });
    friendC = await registerUser(app, { name: 'Друг Виктор' });
    stranger = await registerUser(app, { name: 'Чужой' });
    friendD = await registerUser(app, { name: 'Друг Дмитрий' });

    await makeFriends(app, owner, friendA);
    await makeFriends(app, owner, friendB);
    await makeFriends(app, owner, friendC);
    friendshipOwnerD = (await makeFriends(app, owner, friendD)).friendshipId;
    await makeFriends(app, friendA, stranger); // друг Анны, но не друг организатора
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  const validBody = () => ({
    name: 'День рождения',
    description: 'Приходите с тортом',
    date: '2026-12-31',
    startTime: '18:00',
    endTime: '22:00',
    color: '#FF5A2D',
    inviteeIds: [friendA.id, friendB.id],
  });

  describe('POST /api/events', () => {
    it('создаёт событие с приглашёнными: owner going, остальные invited, owner не дублируется', async () => {
      const body = validBody();
      body.inviteeIds = [friendB.id, owner.id, friendA.id, friendB.id, owner.id];
      const res = await http(app).post('/api/events').set(bearer(owner.token)).send(body).expect(201);
      const event = res.body.event;
      birthdayEventId = event.id;

      expect(event).toEqual({
        id: expect.any(Number),
        name: 'День рождения',
        description: 'Приходите с тортом',
        color: '#FF5A2D',
        date: '2026-12-31',
        startTime: '18:00',
        endTime: '22:00',
        ownerId: owner.id,
        myStatus: 'going',
        participants: [
          { user: expect.objectContaining({ id: owner.id, name: 'Организатор' }), status: 'going' },
          { user: expect.objectContaining({ id: friendA.id, name: 'Друг Анна' }), status: 'invited' },
          { user: expect.objectContaining({ id: friendB.id, name: 'Друг Борис' }), status: 'invited' },
        ],
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
      expect(event.participants).toHaveLength(3);
      expect(event.participants[0].user.password).toBeUndefined();
      expect(event.participants[0].user.email).toBeUndefined();
      expect(new Date(event.createdAt).toISOString()).toBe(event.createdAt);
      expect(new Date(event.updatedAt).toISOString()).toBe(event.updatedAt);
    });

    it('значения по умолчанию: description "", color "#FF5A2D", без приглашённых', async () => {
      const res = await http(app)
        .post('/api/events')
        .set(bearer(owner.token))
        .send({ name: '  Просто встреча  ', date: '2028-02-29', startTime: '00:00', endTime: '23:59' })
        .expect(201);
      const event = res.body.event;
      expect(event.name).toBe('Просто встреча');
      expect(event.description).toBe('');
      expect(event.color).toBe('#FF5A2D');
      expect(event.participants).toHaveLength(1);
      expect(event.participants[0]).toMatchObject({ status: 'going', user: { id: owner.id } });
    });

    it('приглашать можно только принятых друзей: не-друг или неизвестный id → 400', async () => {
      for (const inviteeIds of [[stranger.id], [friendA.id, stranger.id], [999999999], [friendA.id, 999999999]]) {
        const res = await http(app)
          .post('/api/events')
          .set(bearer(owner.token))
          .send({ ...validBody(), inviteeIds })
          .expect(400);
        expect(res.body.message).toBe('Приглашать можно только друзей');
      }
      // pending-заявка — ещё не друг
      const pendingUser = await registerUser(app, { name: 'Ожидающий' });
      await http(app).post('/api/friends/requests').set(bearer(owner.token)).send({ userId: pendingUser.id }).expect(201);
      await http(app)
        .post('/api/events')
        .set(bearer(owner.token))
        .send({ ...validBody(), inviteeIds: [pendingUser.id] })
        .expect(400);
    });

    it('валидирует входные данные (400)', async () => {
      const invalidBodies: Record<string, unknown>[] = [
        { ...validBody(), name: undefined },
        { ...validBody(), name: ' А ' },
        { ...validBody(), name: 'x'.repeat(81) },
        { ...validBody(), name: 123 },
        { ...validBody(), description: 'x'.repeat(1001) },
        { ...validBody(), description: 42 },
        { ...validBody(), date: undefined },
        { ...validBody(), date: '2026-02-31' },
        { ...validBody(), date: '2026-02-29' },
        { ...validBody(), date: '2026-13-01' },
        { ...validBody(), date: '31-12-2026' },
        { ...validBody(), date: '2026-2-3' },
        { ...validBody(), startTime: undefined },
        { ...validBody(), startTime: '9:00' },
        { ...validBody(), startTime: '24:00' },
        { ...validBody(), startTime: '12:60' },
        { ...validBody(), endTime: undefined },
        { ...validBody(), endTime: '25:00' },
        { ...validBody(), endTime: '18:00' }, // равно startTime
        { ...validBody(), endTime: '17:59' }, // раньше startTime
        { ...validBody(), color: 'red' },
        { ...validBody(), color: '#FFF' },
        { ...validBody(), color: '#GGGGGG' },
        { ...validBody(), color: 'FF5A2D' },
        { ...validBody(), inviteeIds: 'not-an-array' },
        { ...validBody(), inviteeIds: [1.5] },
        { ...validBody(), inviteeIds: ['2'] },
        { ...validBody(), inviteeIds: [0] },
        { ...validBody(), inviteeIds: [-5] },
        { ...validBody(), inviteeIds: null },
      ];
      for (const body of invalidBodies) {
        const res = await http(app).post('/api/events').set(bearer(owner.token)).send(body);
        expect(res.status).toBe(400);
      }
    });
  });

  describe('список, получение, сортировка', () => {
    let ownerList: any[];
    let eventA: any;
    let eventB: any;

    beforeAll(async () => {
      eventA = await createEvent(app, owner, {
        name: 'Событие A',
        date: '2026-12-31',
        startTime: '18:00',
        endTime: '20:00',
        inviteeIds: [friendA.id, friendB.id],
      });
      eventB = await createEvent(app, owner, {
        name: 'Событие B',
        date: '2026-12-01',
        startTime: '09:00',
        endTime: '10:00',
        inviteeIds: [friendA.id],
      });
      await createEvent(app, owner, {
        name: 'Событие C',
        date: '2026-12-31',
        startTime: '18:00',
        endTime: '21:00',
        inviteeIds: [friendC.id],
      });
      await createEvent(app, owner, {
        name: 'Событие D',
        date: '2026-12-31',
        startTime: '18:00',
        endTime: '22:00',
      });

      const res = await http(app).get('/api/events').set(bearer(owner.token)).expect(200);
      ownerList = res.body.events;
    });

    it('GET /api/events сортирует по date, startTime, id и отдаёт myStatus', () => {
      const created = ownerList
        .filter((e: any) => e.name.startsWith('Событие '))
        .map((e: any) => e.name);
      expect(created).toEqual(['Событие B', 'Событие A', 'Событие C', 'Событие D']);
      for (const event of ownerList) expect(event.myStatus).toBe('going');
      const sorted = [...ownerList].sort(
        (a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.id - b.id,
      );
      expect(ownerList.map((e: any) => e.id)).toEqual(sorted.map((e: any) => e.id));
    });

    it('участник видит только свои события с myStatus=invited; посторонний — пустой список', async () => {
      const res = await http(app).get('/api/events').set(bearer(friendA.token)).expect(200);
      // День рождения (из первого блока) + eventA + eventB
      expect(res.body.events.map((e: any) => e.id).sort((a: number, b: number) => a - b)).toEqual(
        [birthdayEventId, eventA.id, eventB.id].sort((a, b) => a - b),
      );
      for (const event of res.body.events) expect(event.myStatus).toBe('invited');

      const strangerRes = await http(app).get('/api/events').set(bearer(stranger.token)).expect(200);
      expect(strangerRes.body.events).toEqual([]);
    });

    it('GET /api/events/:id: 200 участнику, 403 не-участнику, 404 если нет, 400 на нечисловой id', async () => {
      const ok = await http(app).get(`/api/events/${eventA.id}`).set(bearer(friendA.token)).expect(200);
      expect(ok.body.event.id).toBe(eventA.id);
      expect(ok.body.event.myStatus).toBe('invited');

      await http(app).get(`/api/events/${eventA.id}`).set(bearer(stranger.token)).expect(403);
      await http(app).get(`/api/events/${eventA.id}`).set(bearer(friendC.token)).expect(403);
      await http(app).get('/api/events/999999').set(bearer(owner.token)).expect(404);
      await http(app).get('/api/events/not-a-number').set(bearer(owner.token)).expect(400);
    });
  });

  describe('PATCH, RSVP, DELETE и каскад', () => {
    let event: any;
    let eventChatId: string;

    beforeAll(async () => {
      event = await createEvent(app, owner, {
        name: 'Исходное событие',
        description: 'Исходное описание',
        date: '2026-12-31',
        startTime: '18:00',
        endTime: '20:00',
        inviteeIds: [friendA.id, friendB.id],
      });
      eventChatId = `event-${event.id}`;
    });

    it('PATCH /api/events/:id: не-организатор → 403, несуществующее → 404', async () => {
      const nonOwner = await http(app)
        .patch(`/api/events/${event.id}`)
        .set(bearer(friendA.token))
        .send({ name: 'Захват события' })
        .expect(403);
      expect(nonOwner.body.message).toBe('Только организатор может изменить событие');

      await http(app)
        .patch(`/api/events/${event.id}`)
        .set(bearer(stranger.token))
        .send({ name: 'Захват события' })
        .expect(403);

      await http(app).patch('/api/events/999999').set(bearer(owner.token)).send({ name: 'Нет события' }).expect(404);
    });

    it('PUT /api/events/:id/rsvp: участники меняют статус, организатор не может отказаться, посторонний → 403', async () => {
      const going = await http(app)
        .put(`/api/events/${event.id}/rsvp`)
        .set(bearer(friendA.token))
        .send({ status: 'going' })
        .expect(200);
      expect(going.body.event.myStatus).toBe('going');

      const declined = await http(app)
        .put(`/api/events/${event.id}/rsvp`)
        .set(bearer(friendB.token))
        .send({ status: 'declined' })
        .expect(200);
      expect(declined.body.event.myStatus).toBe('declined');
      expect(declined.body.event.participants).toEqual([
        expect.objectContaining({ status: 'going', user: expect.objectContaining({ id: owner.id }) }),
        expect.objectContaining({ status: 'going', user: expect.objectContaining({ id: friendA.id }) }),
        expect.objectContaining({ status: 'declined', user: expect.objectContaining({ id: friendB.id }) }),
      ]);

      const ownerGoing = await http(app)
        .put(`/api/events/${event.id}/rsvp`)
        .set(bearer(owner.token))
        .send({ status: 'going' })
        .expect(200);
      expect(ownerGoing.body.event.myStatus).toBe('going');

      const ownerDecline = await http(app)
        .put(`/api/events/${event.id}/rsvp`)
        .set(bearer(owner.token))
        .send({ status: 'declined' })
        .expect(400);
      expect(ownerDecline.body.message).toBe('Организатор не может отказаться от события');

      await http(app)
        .put(`/api/events/${event.id}/rsvp`)
        .set(bearer(stranger.token))
        .send({ status: 'going' })
        .expect(403);
      await http(app)
        .put('/api/events/999999/rsvp')
        .set(bearer(friendA.token))
        .send({ status: 'going' })
        .expect(404);

      for (const body of [{ status: 'invited' }, { status: 'maybe' }, {}]) {
        await http(app).put(`/api/events/${event.id}/rsvp`).set(bearer(friendA.token)).send(body).expect(400);
      }
    });

    it('PATCH синхронизирует приглашённых: сохраняет RSVP, добавляет invited, удаляет лишних', async () => {
      const res = await http(app)
        .patch(`/api/events/${event.id}`)
        .set(bearer(owner.token))
        .send({
          name: '  Обновлённое событие  ',
          description: 'Новое описание',
          color: '#12AB34',
          date: '2027-01-02',
          startTime: '19:00',
          endTime: '22:30',
          inviteeIds: [friendA.id, friendC.id, friendC.id, owner.id],
        })
        .expect(200);
      const updated = res.body.event;

      expect(updated).toMatchObject({
        id: event.id,
        name: 'Обновлённое событие',
        description: 'Новое описание',
        color: '#12AB34',
        date: '2027-01-02',
        startTime: '19:00',
        endTime: '22:30',
        ownerId: owner.id,
        myStatus: 'going',
      });
      expect(updated.participants).toEqual([
        expect.objectContaining({ status: 'going', user: expect.objectContaining({ id: owner.id }) }),
        expect.objectContaining({ status: 'going', user: expect.objectContaining({ id: friendA.id }) }),
        expect.objectContaining({ status: 'invited', user: expect.objectContaining({ id: friendC.id }) }),
      ]);
      expect(updated.createdAt).toBe(event.createdAt);
      expect(new Date(updated.updatedAt).getTime()).toBeGreaterThanOrEqual(new Date(event.createdAt).getTime());

      // удалённый участник теряет доступ к событию и к чату события
      await http(app).get(`/api/events/${event.id}`).set(bearer(friendB.token)).expect(403);
      await http(app).get(`/api/chats/${eventChatId}/messages`).set(bearer(friendB.token)).expect(403);
      await http(app).get(`/api/chats/${eventChatId}/messages`).set(bearer(friendC.token)).expect(200);

      // частичное обновление: остальные поля не меняются
      const partial = await http(app)
        .patch(`/api/events/${event.id}`)
        .set(bearer(owner.token))
        .send({ name: 'Только имя' })
        .expect(200);
      expect(partial.body.event).toMatchObject({
        name: 'Только имя',
        description: 'Новое описание',
        color: '#12AB34',
        date: '2027-01-02',
        startTime: '19:00',
        endTime: '22:30',
      });
      expect(partial.body.event.participants).toHaveLength(3);
    });

    it('PATCH: валидация inviteeIds (только друзья), пустой список удаляет всех приглашённых', async () => {
      await http(app)
        .patch(`/api/events/${event.id}`)
        .set(bearer(owner.token))
        .send({ inviteeIds: [friendA.id, stranger.id] })
        .expect(400);
      await http(app)
        .patch(`/api/events/${event.id}`)
        .set(bearer(owner.token))
        .send({ inviteeIds: [friendA.id, 999999999] })
        .expect(400);

      const cleared = await http(app)
        .patch(`/api/events/${event.id}`)
        .set(bearer(owner.token))
        .send({ inviteeIds: [owner.id] })
        .expect(200);
      expect(cleared.body.event.participants).toEqual([
        expect.objectContaining({ status: 'going', user: expect.objectContaining({ id: owner.id }) }),
      ]);
      await http(app).get(`/api/events/${event.id}`).set(bearer(friendA.token)).expect(403);
      await http(app).get(`/api/events/${event.id}`).set(bearer(friendC.token)).expect(403);

      // возвращаем участников для дальнейших проверок
      const restored = await http(app)
        .patch(`/api/events/${event.id}`)
        .set(bearer(owner.token))
        .send({ inviteeIds: [friendA.id] })
        .expect(200);
      expect(restored.body.event.participants).toHaveLength(2);
    });

    it('PATCH: существующий участник сохраняется даже после удаления дружбы; новый не-друг → 400', async () => {
      const withD = await createEvent(app, owner, {
        name: 'Событие с Дмитрием',
        date: '2027-05-05',
        startTime: '10:00',
        endTime: '11:00',
        inviteeIds: [friendD.id],
      });
      // удаляем дружбу owner ↔ friendD
      await http(app).delete(`/api/friends/${friendshipOwnerD}`).set(bearer(owner.token)).expect(200);

      // Дмитрий уже участник — его можно оставить в списке
      const kept = await http(app)
        .patch(`/api/events/${withD.id}`)
        .set(bearer(owner.token))
        .send({ name: 'Переименовано', inviteeIds: [friendD.id, friendD.id] })
        .expect(200);
      expect(kept.body.event.participants.map((p: any) => p.user.id).sort()).toEqual(
        [owner.id, friendD.id].sort(),
      );

      // Новый приглашённый не-друг (stranger) → 400
      await http(app)
        .patch(`/api/events/${withD.id}`)
        .set(bearer(owner.token))
        .send({ inviteeIds: [friendD.id, stranger.id] })
        .expect(400);

      await http(app).delete(`/api/events/${withD.id}`).set(bearer(owner.token)).expect(200);
    });

    it('PATCH: валидирует итоговый интервал и отдельные поля', async () => {
      const setTimes = await http(app)
        .patch(`/api/events/${event.id}`)
        .set(bearer(owner.token))
        .send({ startTime: '10:00', endTime: '11:00' })
        .expect(200);
      expect(setTimes.body.event.startTime).toBe('10:00');
      expect(setTimes.body.event.endTime).toBe('11:00');

      // новый endTime раньше существующего startTime (10:00)
      await http(app).patch(`/api/events/${event.id}`).set(bearer(owner.token)).send({ endTime: '09:30' }).expect(400);
      // новый startTime равен существующему endTime
      await http(app).patch(`/api/events/${event.id}`).set(bearer(owner.token)).send({ startTime: '11:00' }).expect(400);
      // новый startTime в пределах интервала — ок, затем endTime = startTime → 400
      await http(app).patch(`/api/events/${event.id}`).set(bearer(owner.token)).send({ startTime: '10:30' }).expect(200);
      await http(app).patch(`/api/events/${event.id}`).set(bearer(owner.token)).send({ endTime: '10:30' }).expect(400);

      for (const body of [
        { name: ' А ' },
        { name: 'x'.repeat(81) },
        { description: 'x'.repeat(1001) },
        { date: '2026-02-31' },
        { date: '31.12.2026' },
        { startTime: '25:00' },
        { endTime: '9:00' },
        { color: 'red' },
        { inviteeIds: 'nope' },
      ]) {
        await http(app).patch(`/api/events/${event.id}`).set(bearer(owner.token)).send(body).expect(400);
      }
    });

    it('DELETE /api/events/:id: только организатор; удаляет событие, участников, сообщения и read-state чата события', async () => {
      // сообщение и отметка о прочтении в чате события
      const sent = await http(app)
        .post(`/api/chats/${eventChatId}/messages`)
        .set(bearer(owner.token))
        .send({ text: 'Сообщение в чате события' })
        .expect(201);
      expect(sent.body.message.chatId).toBe(eventChatId);
      await http(app).post(`/api/chats/${eventChatId}/read`).set(bearer(friendA.token)).expect(200);

      const dataSource = app.get(DataSource);
      const messagesRepo = dataSource.getRepository(MessageEntity);
      const readsRepo = dataSource.getRepository(ChatReadEntity);
      const participantsRepo = dataSource.getRepository(EventParticipantEntity);
      expect(await messagesRepo.count({ where: { chatId: eventChatId } })).toBe(1);
      expect(await readsRepo.count({ where: { chatId: eventChatId } })).toBe(1);

      const byParticipant = await http(app).delete(`/api/events/${event.id}`).set(bearer(friendA.token)).expect(403);
      expect(byParticipant.body.message).toBe('Только организатор может удалить событие');
      await http(app).delete(`/api/events/${event.id}`).set(bearer(stranger.token)).expect(403);
      await http(app).delete('/api/events/999999').set(bearer(owner.token)).expect(404);

      const deleted = await http(app).delete(`/api/events/${event.id}`).set(bearer(owner.token)).expect(200);
      expect(deleted.body).toEqual({ ok: true });

      // событие исчезло
      await http(app).get(`/api/events/${event.id}`).set(bearer(owner.token)).expect(404);
      const ownerEvents = await http(app).get('/api/events').set(bearer(owner.token)).expect(200);
      expect(ownerEvents.body.events.find((e: any) => e.id === event.id)).toBeUndefined();

      // каскад в БД
      expect(await messagesRepo.count({ where: { chatId: eventChatId } })).toBe(0);
      expect(await readsRepo.count({ where: { chatId: eventChatId } })).toBe(0);
      expect(await participantsRepo.count({ where: { eventId: event.id } })).toBe(0);

      // чат события больше не существует (404), и его нет в списке чатов
      await http(app).get(`/api/chats/${eventChatId}/messages`).set(bearer(owner.token)).expect(404);
      await http(app).post(`/api/chats/${eventChatId}/read`).set(bearer(friendA.token)).expect(404);
      const chats = await http(app).get('/api/chats').set(bearer(friendA.token)).expect(200);
      expect(chats.body.chats.find((c: any) => c.id === eventChatId)).toBeUndefined();
    });
  });

  describe('Защита от некорректных id и NUL-символов', () => {
    it('id вне int32: path :id → 400 (без 500), огромные inviteeIds → 400', async () => {
      for (const badId of ['2147483648', '99999999999999999999', '0', '-1', 'abc', '1.5']) {
        await http(app).get(`/api/events/${badId}`).set(bearer(owner.token)).expect(400);
        await http(app).patch(`/api/events/${badId}`).set(bearer(owner.token)).send({ name: 'Имя' }).expect(400);
        await http(app).put(`/api/events/${badId}/rsvp`).set(bearer(owner.token)).send({ status: 'going' }).expect(400);
        await http(app).delete(`/api/events/${badId}`).set(bearer(owner.token)).expect(400);
      }
      // максимальный допустимый int32, но события нет → 404
      await http(app).get('/api/events/2147483647').set(bearer(owner.token)).expect(404);

      for (const inviteeIds of [[2147483648], [99999999999999999999], [friendA.id, 2147483648]]) {
        const res = await http(app)
          .post('/api/events')
          .set(bearer(owner.token))
          .send({ ...validBody(), inviteeIds })
          .expect(400);
        expect(res.body.statusCode).toBe(400);
      }

      // PATCH с огромным inviteeIds → 400, событие не меняется
      const existing = await createEvent(app, owner, { name: 'Для проверки id', inviteeIds: [friendA.id] });
      await http(app)
        .patch(`/api/events/${existing.id}`)
        .set(bearer(owner.token))
        .send({ inviteeIds: [2147483648] })
        .expect(400);
      await http(app)
        .patch(`/api/events/${existing.id}`)
        .set(bearer(owner.token))
        .send({ inviteeIds: [99999999999999999999] })
        .expect(400);
      await http(app).delete(`/api/events/${existing.id}`).set(bearer(owner.token)).expect(200);
    });

    it('NUL-символ в названии/описании события → 400 (POST и PATCH), без 500', async () => {
      const before = await http(app).get('/api/events').set(bearer(owner.token)).expect(200);
      await http(app)
        .post('/api/events')
        .set(bearer(owner.token))
        .send({ ...validBody(), name: 'Событие\u0000' })
        .expect(400);
      await http(app)
        .post('/api/events')
        .set(bearer(owner.token))
        .send({ ...validBody(), description: 'описание\u0000' })
        .expect(400);
      const afterRejected = await http(app).get('/api/events').set(bearer(owner.token)).expect(200);
      expect(afterRejected.body.events.length).toBe(before.body.events.length);

      const event = await createEvent(app, owner, { name: 'Чистое событие', description: 'Чистое описание' });
      await http(app).patch(`/api/events/${event.id}`).set(bearer(owner.token)).send({ name: 'Имя\u0000' }).expect(400);
      await http(app).patch(`/api/events/${event.id}`).set(bearer(owner.token)).send({ description: 'текст\u0000' }).expect(400);
      const unchanged = await http(app).get(`/api/events/${event.id}`).set(bearer(owner.token)).expect(200);
      expect(unchanged.body.event.name).toBe('Чистое событие');
      expect(unchanged.body.event.description).toBe('Чистое описание');

      const ok = await http(app).patch(`/api/events/${event.id}`).set(bearer(owner.token)).send({ name: 'Нормальное имя' }).expect(200);
      expect(ok.body.event.name).toBe('Нормальное имя');
      await http(app).delete(`/api/events/${event.id}`).set(bearer(owner.token)).expect(200);
    });
  });
});
