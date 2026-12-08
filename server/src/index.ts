import { Server } from 'colyseus';
import express from 'express';
import { SERVER_PORT } from '../../shared/src/index.ts';
import { MapRoom } from './MapRoom.ts';
import { AuthError, createGuest, initStore, login, register } from './store.ts';

// Per-IP limit on the auth routes, so passwords cannot be guessed at speed.
const hits = new Map<string, { n: number; resetAt: number }>();
function limited(ip: string): boolean {
  const now = Date.now();
  const h = hits.get(ip);
  if (h && now < h.resetAt) return ++h.n > 20;
  hits.set(ip, { n: 1, resetAt: now + 60_000 });
  return false;
}

const server = new Server({
  express: (app) => {
    const auth = express.Router();
    auth.use(express.json({ limit: '2kb' }));
    auth.use((req, res, next) => {
      res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' });
      if (req.method === 'OPTIONS') return void res.sendStatus(204);
      if (limited(req.ip ?? '')) return void res.status(429).json({ error: 'ลองใหม่อีกครั้งในหนึ่งนาที' });
      next();
    });
    const reply = (fn: (body: any) => Promise<{ token: string; char: { name: string } }>) =>
      async (req: express.Request, res: express.Response) => {
        try {
          const acc = await fn(req.body ?? {});
          res.json({ token: acc.token, name: acc.char.name });
        } catch (e) {
          if (e instanceof AuthError) return void res.status(400).json({ error: e.message });
          console.error(e);
          res.status(500).json({ error: 'เซิร์ฟเวอร์ขัดข้อง' });
        }
      };
    auth.post('/guest', reply(() => createGuest()));
    auth.post('/register', reply((b) => register(b.token, b.username, b.password)));
    auth.post('/login', reply((b) => login(b.username, b.password)));
    app.use('/auth', auth);
  },
});

// One room per map per channel: when a channel is full, the next player opens a new one.
server.define('map', MapRoom).filterBy(['map']);

const storage = await initStore();
await server.listen(Number(process.env.PORT) || SERVER_PORT);
console.log(`Thailand Leveling server on :${process.env.PORT || SERVER_PORT} — storage: ${storage}`);
