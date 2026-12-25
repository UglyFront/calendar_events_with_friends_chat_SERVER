import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { isUniqueViolation } from '../src/common/db-errors';
import { FriendshipEntity } from '../src/entities/friendship.entity';
import {
  bearer,
  closeTestApp,
  createTestApp,
  http,
  registerUser,
  RegisteredUser,
} from './utils';

describe('Friends (e2e)', () => {
  let app: INestApplication;
  let alice: RegisteredUser;
  let bob: RegisteredUser;
  let carol: RegisteredUser;
  let dave: RegisteredUser;
  let eve: RegisteredUser;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    alice = await registerUser(app, { name: 'Алиса' });
    bob = await registerUser(app, { name: 'Борис' });
    carol = await registerUser(app, { name: 'Карол' });
    dave = await registerUser(app, { name: 'Дейв' });
    eve = await registerUser(app, { name: 'Ева' });
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('POST /api/friends/requests: self → 400, missing target → 404, invalid body → 400', async () => {
    const self = await http(app)
      .post('/api/friends/requests')
      .set(bearer(alice.token))
      .send({ userId: alice.id })
      .expect(400);
    expect(self.body.message).toBe('Нельзя добавить себя в друзья');

    await http(app)
      .post('/api/friends/requests')
      .set(bearer(alice.token))
      .send({ userId: 999999999 })
      .expect(404);

    for (const body of [{}, { userId: 'abc' }, { userId: 1.5 }, { userId: 0 }, { userId: -3 }, { userId: null }]) {
      await http(app).post('/api/friends/requests').set(bearer(alice.token)).send(body).expect(400);
    }

    const list = await http(app).get('/api/friends').set(bearer(alice.token)).expect(200);
    expect(list.body.friends).toEqual([]);
  });

  it('полный цикл заявки: отправка → входящая → принятие только получателем → друзья', async () => {
    // Alice → Bob
    const created = await http(app)
      .post('/api/friends/requests')
      .set(bearer(alice.token))
      .send({ userId: bob.id })
      .expect(201);
    const friendship = created.body.friendship;
    expect(friendship).toEqual({
      id: expect.any(Number),
      status: 'pending',
      direction: 'outgoing',
      friend: expect.objectContaining({ id: bob.id, name: 'Борис', login: bob.login }),
      createdAt: expect.any(String),
    });
    expect(new Date(friendship.createdAt).toISOString()).toBe(friendship.createdAt);
    expect(friendship.friend.email).toBeUndefined();
    expect(friendship.friend.password).toBeUndefined();

    // повторная исходящая заявка → 409
    const duplicate = await http(app)
      .post('/api/friends/requests')
      .set(bearer(alice.token))
      .send({ userId: bob.id })
      .expect(409);
    expect(duplicate.body.message).toBe('Заявка уже отправлена');

    // Bob видит входящую
    const bobList = await http(app).get('/api/friends').set(bearer(bob.token)).expect(200);
    expect(bobList.body.friends).toHaveLength(1);
    expect(bobList.body.friends[0]).toMatchObject({
      id: friendship.id,
      status: 'pending',
      direction: 'incoming',
      friend: { id: alice.id, name: 'Алиса' },
    });

    // Alice тоже видит исходящую в списке
    const aliceList = await http(app).get('/api/friends').set(bearer(alice.token)).expect(200);
    expect(aliceList.body.friends[0]).toMatchObject({ id: friendship.id, direction: 'outgoing' });

    // не-получатель не может принять (403): Carol и сама Alice
    await http(app)
      .post(`/api/friends/requests/${friendship.id}/accept`)
      .set(bearer(carol.token))
      .expect(403);
    await http(app)
      .post(`/api/friends/requests/${friendship.id}/accept`)
      .set(bearer(alice.token))
      .expect(403);

    // Bob принимает
    const accepted = await http(app)
      .post(`/api/friends/requests/${friendship.id}/accept`)
      .set(bearer(bob.token))
      .expect(200);
    expect(accepted.body.friendship).toMatchObject({
      id: friendship.id,
      status: 'accepted',
      direction: 'friends',
      friend: { id: alice.id },
    });

    // Alice тоже видит direction=friends
    const aliceAfter = await http(app).get('/api/friends').set(bearer(alice.token)).expect(200);
    expect(aliceAfter.body.friends[0]).toMatchObject({ id: friendship.id, status: 'accepted', direction: 'friends' });

    // повторное принятие → 400
    await http(app)
      .post(`/api/friends/requests/${friendship.id}/accept`)
      .set(bearer(bob.token))
      .expect(400);

    // повторная заявка при существующей дружбе (в любую сторону) → 409 «Вы уже друзья»
    const again = await http(app)
      .post('/api/friends/requests')
      .set(bearer(alice.token))
      .send({ userId: bob.id })
      .expect(409);
    expect(again.body.message).toBe('Вы уже друзья');
    const reverse = await http(app)
      .post('/api/friends/requests')
      .set(bearer(bob.token))
      .send({ userId: alice.id })
      .expect(409);
    expect(reverse.body.message).toBe('Вы уже друзья');

    // принять несуществующую заявку → 404
    await http(app).post('/api/friends/requests/999999/accept').set(bearer(bob.token)).expect(404);
  });

  it('встречная заявка автоматически принимается (auto-accept)', async () => {
    // Carol → Dave (pending)
    const first = await http(app)
      .post('/api/friends/requests')
      .set(bearer(carol.token))
      .send({ userId: dave.id })
      .expect(201);
    const id = first.body.friendship.id;

    // Dave → Carol: авто-принятие существующей заявки
    const auto = await http(app)
      .post('/api/friends/requests')
      .set(bearer(dave.token))
      .send({ userId: carol.id })
      .expect(201);
    expect(auto.body.friendship).toMatchObject({
      id,
      status: 'accepted',
      direction: 'friends',
      friend: { id: carol.id },
    });

    // у Carol та же запись, теперь принятая
    const carolList = await http(app).get('/api/friends').set(bearer(carol.token)).expect(200);
    expect(carolList.body.friends).toHaveLength(1);
    expect(carolList.body.friends[0]).toMatchObject({ id, status: 'accepted', direction: 'friends' });

    // новых дублей не появилось
    const daveList = await http(app).get('/api/friends').set(bearer(dave.token)).expect(200);
    expect(daveList.body.friends).toHaveLength(1);
  });

  it('DELETE /api/friends/:id: только участник (403), 404 для несуществующей, удаление обеими сторонами', async () => {
    // Alice ↔ Bob (accepted)
    const req = await http(app)
      .post('/api/friends/requests')
      .set(bearer(alice.token))
      .send({ userId: bob.id })
      .expect(201);
    const friendshipId = req.body.friendship.id;
    await http(app).post(`/api/friends/requests/${friendshipId}/accept`).set(bearer(bob.token)).expect(200);

    // посторонний → 403, несуществующая → 404
    await http(app).delete(`/api/friends/${friendshipId}`).set(bearer(carol.token)).expect(403);
    await http(app).delete('/api/friends/999999').set(bearer(alice.token)).expect(404);

    // удаление получателем (Bob) принятой дружбы
    const removed = await http(app).delete(`/api/friends/${friendshipId}`).set(bearer(bob.token)).expect(200);
    expect(removed.body).toEqual({ ok: true });

    const aliceList = await http(app).get('/api/friends').set(bearer(alice.token)).expect(200);
    expect(aliceList.body.friends.find((f: any) => f.id === friendshipId)).toBeUndefined();
    const bobList = await http(app).get('/api/friends').set(bearer(bob.token)).expect(200);
    expect(bobList.body.friends.find((f: any) => f.id === friendshipId)).toBeUndefined();

    // после удаления можно снова отправить заявку
    await http(app).post('/api/friends/requests').set(bearer(alice.token)).send({ userId: bob.id }).expect(201);

    // отмена исходящей заявки отправителем (Dave → Eve)
    const outgoing = await http(app)
      .post('/api/friends/requests')
      .set(bearer(dave.token))
      .send({ userId: eve.id })
      .expect(201);
    const outgoingId = outgoing.body.friendship.id;
    await http(app).delete(`/api/friends/${outgoingId}`).set(bearer(dave.token)).expect(200);
    const eveList = await http(app).get('/api/friends').set(bearer(eve.token)).expect(200);
    expect(eveList.body.friends.find((f: any) => f.id === outgoingId)).toBeUndefined();

    // отклонение входящей заявки получателем (Carol → Eve, отклоняет Eve)
    const incoming = await http(app)
      .post('/api/friends/requests')
      .set(bearer(carol.token))
      .send({ userId: eve.id })
      .expect(201);
    const incomingId = incoming.body.friendship.id;
    await http(app).delete(`/api/friends/${incomingId}`).set(bearer(eve.token)).expect(200);
    const carolList = await http(app).get('/api/friends').set(bearer(carol.token)).expect(200);
    expect(carolList.body.friends.find((f: any) => f.id === incomingId)).toBeUndefined();
  });

  it('id вне int32 (body userId и path :id) → 400, без 500', async () => {
    for (const body of [{ userId: 2147483648 }, { userId: 99999999999999999999 }, { userId: 2147483647 + 1 }]) {
      await http(app).post('/api/friends/requests').set(bearer(alice.token)).send(body).expect(400);
    }
    await http(app)
      .post('/api/friends/requests')
      .set(bearer(alice.token))
      .send({ userId: 2147483647 })
      .expect(404); // валидный int32, но пользователя нет

    for (const badId of ['2147483648', '99999999999999999999', '0', '-1', 'abc', '1.5']) {
      await http(app).post(`/api/friends/requests/${badId}/accept`).set(bearer(bob.token)).expect(400);
      await http(app).delete(`/api/friends/${badId}`).set(bearer(alice.token)).expect(400);
    }
    // максимальный допустимый int32, но записи нет → 404
    await http(app).post('/api/friends/requests/2147483647/accept').set(bearer(bob.token)).expect(404);
    await http(app).delete('/api/friends/2147483647').set(bearer(alice.token)).expect(404);
  });

  it('уникальность пары (userLow,userHigh) в БД и конкурентные заявки/принятия не создают дублей', async () => {
    const repo = app.get(DataSource).getRepository(FriendshipEntity);
    const low = Math.min(alice.id, bob.id);
    const high = Math.max(alice.id, bob.id);
    const pairWhere = [
      { senderId: alice.id, receiverId: bob.id },
      { senderId: bob.id, receiverId: alice.id },
    ];

    // 1) прямой дубль пары в БД отклоняется уникальным индексом
    const original = await repo.save(
      repo.create({
        senderId: alice.id,
        receiverId: bob.id,
        userLow: low,
        userHigh: high,
        status: 'pending',
      }),
    );
    let caught: unknown;
    try {
      await repo.save(
        repo.create({
          senderId: bob.id,
          receiverId: alice.id,
          userLow: low,
          userHigh: high,
          status: 'pending',
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(isUniqueViolation(caught)).toBe(true);
    await repo.delete({ id: original.id });

    // 2) конкурентные одинаковые заявки: ровно одна 201, остальные 409, в БД одна строка
    const sameDirection = await Promise.all(
      [1, 2, 3, 4].map(async () =>
        http(app).post('/api/friends/requests').set(bearer(alice.token)).send({ userId: bob.id }),
      ),
    );
    const statuses = sameDirection.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(3);
    const rows = await repo.find({ where: pairWhere });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('pending');
    expect(rows[0].userLow).toBe(low);
    expect(rows[0].userHigh).toBe(high);

    // 3) одновременные встречные заявки: без 500, в БД остаётся одна связь (accepted)
    await http(app).delete(`/api/friends/${rows[0].id}`).set(bearer(alice.token)).expect(200);
    const [forward, reverse] = await Promise.all([
      http(app).post('/api/friends/requests').set(bearer(alice.token)).send({ userId: bob.id }),
      http(app).post('/api/friends/requests').set(bearer(bob.token)).send({ userId: alice.id }),
    ]);
    for (const response of [forward, reverse]) expect([201, 409]).toContain(response.status);
    expect([forward.status, reverse.status]).toContain(201);
    const afterRace = await repo.find({ where: pairWhere });
    expect(afterRace).toHaveLength(1);
    expect(afterRace[0].status).toBe('accepted');
    expect(afterRace[0].userLow).toBe(low);
    expect(afterRace[0].userHigh).toBe(high);

    // 4) конкурентное принятие одной заявки: один 200, остальные 400, без 500
    await http(app).delete(`/api/friends/${afterRace[0].id}`).set(bearer(alice.token)).expect(200);
    const created = await http(app)
      .post('/api/friends/requests')
      .set(bearer(alice.token))
      .send({ userId: bob.id })
      .expect(201);
    const acceptResponses = await Promise.all(
      [1, 2, 3].map(async () =>
        http(app)
          .post(`/api/friends/requests/${created.body.friendship.id}/accept`)
          .set(bearer(bob.token)),
      ),
    );
    const acceptStatuses = acceptResponses.map((r) => r.status).sort();
    expect(acceptStatuses.filter((s) => s === 200)).toHaveLength(1);
    expect(acceptStatuses.filter((s) => s === 400)).toHaveLength(2);
    expect(await repo.count({ where: pairWhere })).toBe(1);

    // 5) после гонок дружба работает: оба видят direction=friends
    const [aliceList, bobList] = await Promise.all([
      http(app).get('/api/friends').set(bearer(alice.token)).expect(200),
      http(app).get('/api/friends').set(bearer(bob.token)).expect(200),
    ]);
    expect(aliceList.body.friends.find((f: any) => f.friend.id === bob.id)).toMatchObject({
      status: 'accepted',
      direction: 'friends',
    });
    expect(bobList.body.friends.find((f: any) => f.friend.id === alice.id)).toMatchObject({
      status: 'accepted',
      direction: 'friends',
    });
  });
});
