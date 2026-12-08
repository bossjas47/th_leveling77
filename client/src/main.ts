// Game client: login, connection, input, prediction of the local player, HUD.
import { Client, type Room } from '@colyseus/sdk';
import {
  MAPS, MOBS, PLAYER_HEIGHT, SERVER_PORT, SKILL, STAT_KEYS, moveStep,
  type AoeMessage, type ChatMessage, type HitMessage, type MapDef, type MapId, type MeMessage, type MobKind, type StatKey, type TravelMessage,
} from '../../shared/src/index.ts';
import { SHEETS, World } from './scene.ts';

const SERVER = import.meta.env.VITE_SERVER_URL || `${location.protocol}//${location.hostname}:${SERVER_PORT}`;
const TOKEN_KEY = 'tl_token';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const STAT_INFO: Record<StatKey, [string, string]> = {
  str: ['STR', 'พลังโจมตีปกติ'],
  agi: ['AGI', 'ความเร็วเดินและความถี่การโจมตี'],
  vit: ['VIT', 'พลังชีวิตสูงสุด'],
  int: ['INT', 'ความแรงของสกิล'],
  per: ['PER', 'โอกาสคริติคอล'],
};

const world = new World($<HTMLCanvasElement>('game'));
const client = new Client(SERVER);

let room: Room<any> | null = null;
let map: MapDef = MAPS.bangkok;
let me: MeMessage | null = null;
let traveling = false;
let target = '';
let skillReadyAt = 0;
let chatWorld = false;
const local = { x: 0, z: 0 }; // predicted position of our own character
const facing = { dx: 0, dz: 1 };
const stick = { x: 0, y: 0 };
const keys = new Set<string>();
let sent = { dx: 0, dz: 0, at: 0 };

// ---------- login ----------

async function api(path: string, body: object): Promise<{ token: string; name: string }> {
  const res = await fetch(`${SERVER}/auth/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? 'เกิดข้อผิดพลาด');
  return data;
}

async function start(getToken: () => Promise<string>, errorEl: HTMLElement) {
  errorEl.textContent = '';
  try {
    localStorage.setItem(TOKEN_KEY, await getToken());
    await join('bangkok');
    $('login').hidden = true;
    $('ui').hidden = false;
  } catch (e) {
    localStorage.removeItem(TOKEN_KEY);
    $('login').hidden = false;
    errorEl.textContent = e instanceof TypeError ? 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้' : (e as Error).message || 'เข้าสู่ระบบไม่สำเร็จ';
  }
}

$('btn-guest').onclick = () => start(async () => (await api('guest', {})).token, $('login-err'));
$('btn-login').onclick = () =>
  start(async () => (await api('login', { username: $<HTMLInputElement>('in-user').value, password: $<HTMLInputElement>('in-pass').value })).token, $('login-err'));
$('btn-logout').onclick = () => {
  localStorage.removeItem(TOKEN_KEY);
  location.reload();
};
$('btn-bind').onclick = async () => {
  try {
    await api('register', { token: localStorage.getItem(TOKEN_KEY), username: $<HTMLInputElement>('bind-user').value, password: $<HTMLInputElement>('bind-pass').value });
    location.reload(); // rejoin so everyone sees the new name
  } catch (e) {
    $('bind-err').textContent = (e as Error).message;
  }
};

// ---------- connection ----------

async function join(id: MapId) {
  const r = await client.joinOrCreate<any>('map', { map: id, token: localStorage.getItem(TOKEN_KEY) });
  room = r;
  map = MAPS[id];
  target = '';
  traveling = false;
  local.x = map.spawn.x;
  local.z = map.spawn.z;
  sent = { dx: 0, dz: 0, at: 0 };
  world.loadMap(map);
  $('mapname').textContent = map.nameTh;
  $('actions').hidden = map.safe;

  r.onMessage('me', (m: MeMessage) => {
    me = m;
    renderStats();
  });
  r.onMessage('hit', (m: HitMessage) => {
    const mine = m.id === r.sessionId;
    if (m.by) world.attack(m.by, m.id);
    world.hurt(m.id);
    world.floatText(m.id, `${m.crit ? 'CRIT ' : ''}${m.dmg}`, mine ? '#ff6b6b' : m.crit ? '#ffd36b' : '#ffffff', m.crit ? 0.7 : 0.5);
  });
  r.onMessage('aoe', (m: AoeMessage) => {
    world.telegraph(m.x, m.z, m.r, m.ms, m.hostile);
    world.cast(m.by, m.x, m.z);
    // Player skills explode when they land; sized so the blast's outer ring matches the damage radius.
    if (!m.hostile) setTimeout(() => room === r && world.playSheet(SHEETS.shadowBurst, m.x, m.z, m.r / 0.42), m.ms);
  });
  r.onMessage('levelup', (m: { id: string }) => world.floatText(m.id, 'LEVEL UP!', '#ffd36b', 0.8));
  r.onMessage('chat', addChat);
  r.onMessage('travel', async (m: TravelMessage) => {
    traveling = true;
    if (m.dead) toast('คุณพ่ายแพ้ — ถูกส่งกลับเมือง');
    await r.leave();
    await join(m.map).catch(() => lost('ย้ายแผนที่ไม่สำเร็จ'));
  });
  r.onLeave((code: number) => {
    if (room !== r || traveling) return;
    lost(code === 4001 ? 'บัญชีนี้ถูกเข้าใช้จากที่อื่น' : 'หลุดการเชื่อมต่อ');
  });
}

function lost(text: string) {
  room = null;
  toast(`${text} — แตะเพื่อเข้าใหม่`, 0);
  $('toast').style.pointerEvents = 'auto';
  $('toast').onclick = () => location.reload();
}

// ---------- HUD ----------

let toastTimer = 0;
function toast(text: string, ms = 2500) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = window.setTimeout(() => ($('toast').hidden = true), ms);
}

function addChat(m: ChatMessage) {
  const line = document.createElement('div');
  if (m.world) line.className = 'w';
  const name = document.createElement('b');
  name.textContent = `${m.world ? '[โลก] ' : ''}${m.name}: `;
  line.append(name, m.text);
  const log = $('chatlog');
  log.append(line);
  while (log.childElementCount > 6) log.firstElementChild!.remove();
}

function renderStats() {
  if (!me) return;
  const c = me.char;
  $('hud-name').textContent = c.name;
  $('hud-lv').textContent = `Lv.${c.level} · แรงก์ ${c.rank}`;
  ($('exp').firstElementChild as HTMLElement).style.width = `${(100 * c.exp) / me.expNext}%`;
  $('exp-text').textContent = `${c.exp} / ${me.expNext}`;
  $('btn-stats').classList.toggle('has-points', c.points > 0);
  $('stat-points').textContent = c.points ? `แต้มคงเหลือ ${c.points}` : '';
  $('bind').hidden = !me.guest;
  $('stat-list').replaceChildren(...STAT_KEYS.map((key) => {
    const row = document.createElement('div');
    row.className = 'stat';
    const [label, desc] = STAT_INFO[key];
    row.innerHTML = `<b>${label}</b><span>${desc}</span><em>${c.stats[key]}</em>`;
    const plus = document.createElement('button');
    plus.textContent = '+';
    plus.disabled = c.points < 1;
    plus.onclick = () => room?.send('alloc', { stat: key });
    row.append(plus);
    return row;
  }));
}

$('btn-stats').onclick = () => ($('stats').hidden = !$('stats').hidden);
$('chat-scope').onclick = () => {
  chatWorld = !chatWorld;
  $('chat-scope').textContent = chatWorld ? 'โลก' : 'แผนที่';
};
$<HTMLFormElement>('chatform').onsubmit = (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('chat-in');
  if (input.value.trim()) room?.send('chat', { text: input.value, world: chatWorld });
  input.value = '';
  input.blur();
};

// ---------- input ----------

const typing = () => document.activeElement instanceof HTMLInputElement;
addEventListener('keydown', (e) => {
  if (typing()) return;
  keys.add(e.code);
  if (e.code === 'Space') attackNearest();
  if (e.code === 'KeyQ') castSkill();
  if (e.code === 'KeyG') world.toggleDebugGrid();
  if (e.code === 'Enter') $('chat-in').focus();
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

const joy = $('joy'), knob = joy.firstElementChild as HTMLElement;
function moveStick(e: PointerEvent) {
  const r = joy.getBoundingClientRect();
  let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = -(e.clientY - r.top - r.height / 2) / (r.height / 2);
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  stick.x = x;
  stick.y = y;
  knob.style.transform = `translate(${x * 38}px, ${-y * 38}px)`;
}
joy.onpointerdown = (e) => {
  joy.setPointerCapture(e.pointerId);
  moveStick(e);
};
joy.onpointermove = (e) => joy.hasPointerCapture(e.pointerId) && moveStick(e);
joy.onpointerup = joy.onpointercancel = () => {
  stick.x = stick.y = 0;
  knob.style.transform = '';
};

function setTarget(id: string) {
  target = id;
  room?.send('target', { id });
}

function nearestMob(to: { x: number; z: number }, within: number): string {
  let best = '', bestD = within;
  room?.state.mobs?.forEach((m: any, id: string) => {
    const d = Math.hypot(m.x - to.x, m.z - to.z);
    if (d < bestD) { bestD = d; best = id; }
  });
  return best;
}

function attackNearest() {
  const id = nearestMob(local, 10);
  if (id) setTarget(id);
}

function castSkill(at?: { x: number; z: number }) {
  if (!room || map.safe || performance.now() < skillReadyAt) return;
  const mob = target && room.state.mobs.get(target);
  const aim = at ?? (mob ? { x: mob.x, z: mob.z } : { x: local.x + facing.dx * 4, z: local.z + facing.dz * 4 });
  room.send('skill', aim);
  skillReadyAt = performance.now() + SKILL.cooldownMs;
}

$('btn-attack').onpointerdown = attackNearest;
$('btn-skill').onpointerdown = () => castSkill();
const canvas = $('game');
canvas.oncontextmenu = (e) => e.preventDefault();
canvas.onpointerdown = (e) => {
  const at = world.screenToFloor(e.clientX, e.clientY);
  if (e.button === 2) return castSkill(at); // desktop: right-click aims the skill
  const id = nearestMob(at, 1.5);
  if (id) setTarget(id);
};

function readMove() {
  let x = stick.x, y = stick.y;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) x -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) x += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) y += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) y -= 1;
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  return world.stickToWorld(x, y);
}

// ---------- frame loop ----------

function syncEntities(r: Room<any>) {
  const seen = new Set<string>();
  r.state.players?.forEach((p: any, id: string) => {
    seen.add(id);
    const mine = id === r.sessionId;
    if (!world.has(id)) world.add(id, 'player', `${p.name} Lv.${p.level}`, mine ? 0x4da3ff : 0x8f7bff, PLAYER_HEIGHT, p.x, p.z, mine);
    if (mine) world.set(id, local.x, local.z, p.hp / p.maxHp, true);
    else world.set(id, p.x, p.z, p.hp / p.maxHp);
  });
  r.state.mobs?.forEach((m: any, id: string) => {
    seen.add(id);
    const def = MOBS[m.kind as MobKind];
    if (!world.has(id)) world.add(id, m.kind, def.name, m.kind === 'goblin' ? 0x5fae4a : 0xb5482f, def.height, m.x, m.z);
    world.set(id, m.x, m.z, m.hp / m.maxHp);
  });
  world.ids().forEach((id) => seen.has(id) || world.remove(id, true));
}

let last = performance.now();
function frame(now: number) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  const r = room;
  const self = r?.state.players?.get(r.sessionId);

  if (r && self && me && !traveling) {
    const { dx, dz } = readMove();
    const moving = Math.hypot(dx, dz) > 0.05;
    if (moving) Object.assign(facing, { dx, dz });
    // Tell the server when the direction changes, and repeat while moving in case a packet was lost.
    if (Math.abs(dx - sent.dx) + Math.abs(dz - sent.dz) > 0.02 || (moving && now - sent.at > 250)) {
      sent = { dx: moving ? dx : 0, dz: moving ? dz : 0, at: now };
      r.send('move', { dx: sent.dx, dz: sent.dz });
    }
    // Move now instead of waiting for the server, then drift back to its answer.
    if (moving) moveStep(map, local, dx * me.speed * dt, dz * me.speed * dt);
    const ex = self.x - local.x, ez = self.z - local.z, err = Math.hypot(ex, ez);
    const pull = err > 2 ? 1 : moving ? (err > 0.8 ? 0.1 : 0) : 1 - Math.exp(-10 * dt);
    local.x += ex * pull;
    local.z += ez * pull;

    if (target && !r.state.mobs.has(target)) target = '';
    ($('hp').firstElementChild as HTMLElement).style.width = `${Math.max(0, (100 * self.hp) / self.maxHp)}%`;
    $('hp-text').textContent = `${Math.max(0, self.hp)} / ${self.maxHp}`;
    const cd = Math.max(0, skillReadyAt - now) / SKILL.cooldownMs;
    ($('btn-skill').firstElementChild as HTMLElement).style.transform = `scaleY(${cd})`;
  }

  if (r && !traveling) syncEntities(r);
  world.setTarget(target || null);
  world.update(dt, r?.sessionId ?? null);
  requestAnimationFrame(frame);
}
// Dev tool: /?guide=gate_e draws that map's layout guide instead of starting the game (see tools/guide.cjs).
const guideMap = MAPS[new URLSearchParams(location.search).get('guide') as MapId];
if (guideMap) (window as any).__guide = world.renderGuide(guideMap, 48);
else requestAnimationFrame(frame);

if (!guideMap && localStorage.getItem(TOKEN_KEY)) void start(async () => localStorage.getItem(TOKEN_KEY)!, $('login-err'));
