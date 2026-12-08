// One room = one channel of one map. The server decides every position, hit and reward.
import { Room, ServerError, type Client } from 'colyseus';
import { schema, t, type SchemaType } from '@colyseus/schema';
import {
  ATTACK_RANGE, MAPS, MOBS, MOB_ATTACK_COOLDOWN, MOB_ATTACK_RANGE, POINTS_PER_LEVEL, SKILL, STAT_KEYS, TICK_MS,
  attackCooldownOf, attackOf, critChanceOf, expToNext, maxHpOf, moveStep, skillDamageOf, speedOf,
  type AoeMessage, type ChatMessage, type HitMessage, type MapDef, type MeMessage, type MobKind, type StatKey, type TravelMessage,
} from '../../shared/src/index.ts';
import { accountByToken, saveAccount, type Account } from './store.ts';

const Player = schema({
  name: t.string(), x: t.float32(), z: t.float32(), hp: t.int32(), maxHp: t.int32(), level: t.uint16(), rank: t.string(),
}, 'Player');
type Player = SchemaType<typeof Player>;

const Mob = schema({ kind: t.string(), x: t.float32(), z: t.float32(), hp: t.int32(), maxHp: t.int32() }, 'Mob');
type Mob = SchemaType<typeof Mob>;

const State = schema({ map: t.string(), players: t.map(Player), mobs: t.map(Mob) }, 'State');

interface PlayerRt {
  acc: Account;
  client: Client;
  dx: number;
  dz: number;
  target: string;
  attackCd: number;
  skillReadyAt: number;
  lastChatAt: number;
  leaving: boolean;
}

interface MobRt {
  kind: MobKind;
  home: { x: number; z: number };
  target: string;
  attackCd: number;
  respawnAt: number; // 0 while alive
  nextSlamAt: number;
}

interface Aoe { x: number; z: number; r: number; at: number; dmg: number; by: string; hostile: boolean }

// One live session per account across all rooms.
const online = new Map<string, Client>();

const BAD_WORDS = /fuck|shit|ควย|เหี้ย|สัส|เย็ด/gi;
const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export class MapRoom extends Room {
  state = new State();
  map!: MapDef;
  now = 0;
  rt = new Map<string, PlayerRt>();
  mobRt = new Map<string, MobRt>();
  aoes: Aoe[] = [];

  async onAuth(_client: Client, options: any) {
    const acc = await accountByToken(options?.token);
    if (!acc) throw new ServerError(401, 'invalid token');
    return acc;
  }

  onCreate(options: any) {
    const map = MAPS[options?.map as keyof typeof MAPS];
    if (!map) throw new ServerError(400, 'unknown map');
    this.map = map;
    this.maxClients = map.maxClients;
    this.state.map = map.id;

    map.mobSpawns.forEach((s, i) => {
      this.mobRt.set(`m${i}`, { kind: s.kind, home: { x: s.x, z: s.z }, target: '', attackCd: 0, respawnAt: 0, nextSlamAt: 0 });
      this.spawnMob(`m${i}`);
    });

    this.onMessage('move', (client, m) => {
      const p = this.rt.get(client.sessionId);
      if (!p) return;
      let dx = num(m?.dx), dz = num(m?.dz);
      const len = Math.hypot(dx, dz);
      if (len > 1) { dx /= len; dz /= len; }
      p.dx = dx; p.dz = dz;
    });

    this.onMessage('target', (client, m) => {
      const p = this.rt.get(client.sessionId);
      if (p) p.target = typeof m?.id === 'string' && this.state.mobs.has(m.id) ? m.id : '';
    });

    this.onMessage('skill', (client, m) => {
      const p = this.rt.get(client.sessionId);
      const me = this.state.players.get(client.sessionId);
      if (!p || !me || this.map.safe || this.now < p.skillReadyAt) return;
      // Clamp the aim point to the skill's range so a hacked client cannot hit across the map.
      let ox = num(m?.x) - me.x, oz = num(m?.z) - me.z;
      const len = Math.hypot(ox, oz);
      if (len > SKILL.range) { ox *= SKILL.range / len; oz *= SKILL.range / len; }
      p.skillReadyAt = this.now + SKILL.cooldownMs;
      this.addAoe({ x: me.x + ox, z: me.z + oz, r: SKILL.radius, at: this.now + SKILL.delayMs, dmg: skillDamageOf(p.acc.char), by: client.sessionId, hostile: false });
    });

    this.onMessage('alloc', (client, m) => {
      const p = this.rt.get(client.sessionId);
      const me = this.state.players.get(client.sessionId);
      const stat = m?.stat as StatKey;
      if (!p || !me || !STAT_KEYS.includes(stat) || p.acc.char.points < 1) return;
      p.acc.char.points--;
      p.acc.char.stats[stat]++;
      me.maxHp = maxHpOf(p.acc.char);
      this.sendMe(p);
    });

    this.onMessage('chat', (client, m) => {
      const p = this.rt.get(client.sessionId);
      const text = typeof m?.text === 'string' ? m.text.trim().slice(0, 120).replace(BAD_WORDS, '***') : '';
      if (!p || !text || this.now - p.lastChatAt < 1000) return;
      p.lastChatAt = this.now;
      const msg: ChatMessage = { name: p.acc.char.name, text, world: !!m.world };
      if (msg.world) this.presence.publish('chat:world', msg);
      else this.broadcast('chat', msg);
    });
    this.presence.subscribe('chat:world', (msg: ChatMessage) => this.broadcast('chat', msg));

    this.setSimulationInterval((dt) => this.tick(Math.min(dt, 200)), TICK_MS);
    this.clock.setInterval(() => this.rt.forEach((p) => void saveAccount(p.acc).catch(console.error)), 60_000);
  }

  onJoin(client: Client, _options: any, acc: Account) {
    online.get(acc.id)?.leave(4001); // same account opened elsewhere: the older session goes
    online.set(acc.id, client);

    const p = new Player();
    p.name = acc.char.name;
    p.x = this.map.spawn.x;
    p.z = this.map.spawn.z;
    p.maxHp = maxHpOf(acc.char);
    p.hp = p.maxHp;
    p.level = acc.char.level;
    p.rank = acc.char.rank;
    this.state.players.set(client.sessionId, p);

    const rt: PlayerRt = { acc, client, dx: 0, dz: 0, target: '', attackCd: 0, skillReadyAt: 0, lastChatAt: 0, leaving: false };
    this.rt.set(client.sessionId, rt);
    this.sendMe(rt);
  }

  async onLeave(client: Client) {
    const p = this.rt.get(client.sessionId);
    this.rt.delete(client.sessionId);
    this.state.players.delete(client.sessionId);
    if (!p) return;
    if (online.get(p.acc.id) === client) online.delete(p.acc.id);
    await saveAccount(p.acc);
  }

  onDispose() {
    this.presence.unsubscribe('chat:world');
  }

  // ---------- simulation ----------

  tick(dtMs: number) {
    this.now += dtMs;
    const dt = dtMs / 1000;

    this.rt.forEach((p, id) => {
      const me = this.state.players.get(id);
      if (!me || p.leaving) return;
      const step = speedOf(p.acc.char) * dt;
      if (p.dx || p.dz) moveStep(this.map, me, p.dx * step, p.dz * step);
      if (this.map.safe && me.hp < me.maxHp) me.hp = Math.min(me.maxHp, me.hp + Math.ceil(me.maxHp * 0.1 * dt));

      const portal = this.map.portals.find((o) => dist(o, me) < 0.6);
      if (portal) return this.travel(p, { map: portal.to });

      p.attackCd -= dt;
      const mob = p.target && this.state.mobs.get(p.target);
      if (mob && p.attackCd <= 0 && dist(me, mob) <= ATTACK_RANGE) {
        p.attackCd = attackCooldownOf(p.acc.char);
        const crit = Math.random() < critChanceOf(p.acc.char);
        this.damageMob(p.target, attackOf(p.acc.char) * (crit ? 2 : 1), id, crit, true);
      }
    });

    this.mobRt.forEach((m, id) => this.tickMob(id, m, dt));

    for (let i = this.aoes.length - 1; i >= 0; i--) {
      const a = this.aoes[i];
      if (this.now < a.at) continue;
      this.aoes.splice(i, 1);
      if (a.hostile) this.state.players.forEach((pl, pid) => { if (dist(pl, a) <= a.r) this.damagePlayer(pid, a.dmg); });
      else [...this.state.mobs.entries()].forEach(([mid, mob]) => { if (dist(mob, a) <= a.r) this.damageMob(mid, a.dmg, a.by); });
    }
  }

  tickMob(id: string, m: MobRt, dt: number) {
    const def = MOBS[m.kind];
    const mob = this.state.mobs.get(id);
    if (!mob) {
      if (this.now >= m.respawnAt) this.spawnMob(id);
      return;
    }

    // Keep the current target while it stays near; otherwise take the nearest player in aggro range.
    let target = this.state.players.get(m.target);
    if (!target || dist(target, mob) > def.aggro * 2) {
      m.target = '';
      target = undefined;
      let best = def.aggro;
      this.state.players.forEach((pl, pid) => {
        const d = dist(pl, mob);
        if (d < best) { best = d; m.target = pid; target = pl; }
      });
    }

    m.attackCd -= dt;
    const goal = target ?? m.home;
    const d = dist(goal, mob);
    const stopAt = target ? MOB_ATTACK_RANGE * 0.8 : 0.2;
    if (d > stopAt) {
      const step = Math.min(def.speed * dt, d - stopAt);
      moveStep(this.map, mob, ((goal.x - mob.x) / d) * step, ((goal.z - mob.z) / d) * step);
    }
    if (!target) {
      if (mob.hp < mob.maxHp && d < 0.5) mob.hp = mob.maxHp; // back home: reset
      return;
    }
    if (d <= MOB_ATTACK_RANGE && m.attackCd <= 0) {
      m.attackCd = MOB_ATTACK_COOLDOWN;
      this.damagePlayer(m.target, def.atk, id);
    }
    if (def.slam && this.now >= m.nextSlamAt) {
      m.nextSlamAt = this.now + def.slam.everyMs;
      this.addAoe({ x: target.x, z: target.z, r: def.slam.radius, at: this.now + def.slam.delayMs, dmg: def.atk * 2, by: id, hostile: true });
    }
  }

  spawnMob(id: string) {
    const m = this.mobRt.get(id)!;
    const mob = new Mob();
    mob.kind = m.kind;
    mob.x = m.home.x;
    mob.z = m.home.z;
    mob.maxHp = mob.hp = MOBS[m.kind].hp;
    m.target = '';
    m.respawnAt = 0;
    m.nextSlamAt = this.now + 3000;
    this.state.mobs.set(id, mob);
  }

  addAoe(a: Aoe) {
    this.aoes.push(a);
    this.broadcast('aoe', { x: a.x, z: a.z, r: a.r, ms: a.at - this.now, hostile: a.hostile, by: a.by } satisfies AoeMessage);
  }

  damageMob(id: string, dmg: number, by: string, crit = false, melee = false) {
    const mob = this.state.mobs.get(id);
    const m = this.mobRt.get(id);
    if (!mob || !m) return;
    mob.hp -= dmg;
    m.target = by;
    this.broadcast('hit', { id, dmg, crit, by: melee ? by : undefined } satisfies HitMessage);
    if (mob.hp > 0) return;
    this.state.mobs.delete(id);
    m.respawnAt = this.now + MOBS[m.kind].respawnMs;
    const killer = this.rt.get(by);
    if (killer) this.gainExp(killer, MOBS[m.kind].exp);
  }

  damagePlayer(id: string, dmg: number, by?: string) {
    const me = this.state.players.get(id);
    const p = this.rt.get(id);
    if (!me || !p || p.leaving) return;
    me.hp -= dmg;
    this.broadcast('hit', { id, dmg, by } satisfies HitMessage);
    if (me.hp <= 0) this.travel(p, { map: 'bangkok', dead: true });
  }

  gainExp(p: PlayerRt, exp: number) {
    const c = p.acc.char;
    const me = this.state.players.get(p.client.sessionId);
    c.exp += exp;
    while (c.exp >= expToNext(c.level)) {
      c.exp -= expToNext(c.level);
      c.level++;
      c.points += POINTS_PER_LEVEL;
      if (me) {
        me.level = c.level;
        me.maxHp = me.hp = maxHpOf(c);
      }
      this.broadcast('levelup', { id: p.client.sessionId });
    }
    this.sendMe(p);
  }

  /** Tells the client to switch rooms; it stops being simulated here until it leaves. */
  travel(p: PlayerRt, to: TravelMessage) {
    p.leaving = true;
    p.dx = p.dz = 0;
    p.client.send('travel', to);
  }

  sendMe(p: PlayerRt) {
    const c = p.acc.char;
    p.client.send('me', { char: c, guest: !p.acc.username, expNext: expToNext(c.level), speed: speedOf(c) } satisfies MeMessage);
  }
}
