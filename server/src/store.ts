// Accounts and their character. PostgreSQL when DATABASE_URL is set, otherwise memory (lost on restart).
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import pg from 'pg';
import { newCharacter, type Character } from '../../shared/src/index.ts';

export interface Account {
  id: string;
  token: string;
  username: string | null;
  passHash: string | null;
  char: Character;
}

const pool = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null;
// Accounts seen by this process. While a player is online this copy is the truth; the DB is the backup.
const byToken = new Map<string, Account>();

export async function initStore(): Promise<string> {
  if (!pool) return 'memory (set DATABASE_URL to use PostgreSQL)';
  await pool.query(`CREATE TABLE IF NOT EXISTS accounts (
    id uuid PRIMARY KEY,
    token text UNIQUE NOT NULL,
    username text UNIQUE,
    pass_hash text,
    char jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  return 'PostgreSQL';
}

const fromRow = (r: any): Account => ({ id: r.id, token: r.token, username: r.username, passHash: r.pass_hash, char: r.char });

function remember(acc: Account): Account {
  const known = [...byToken.values()].find((a) => a.id === acc.id);
  if (known) return known;
  byToken.set(acc.token, acc);
  return acc;
}

export async function accountByToken(token: unknown): Promise<Account | null> {
  if (typeof token !== 'string' || token.length < 20) return null;
  const cached = byToken.get(token);
  if (cached || !pool) return cached ?? null;
  const { rows } = await pool.query('SELECT * FROM accounts WHERE token = $1', [token]);
  return rows[0] ? remember(fromRow(rows[0])) : null;
}

async function accountByUsername(username: string): Promise<Account | null> {
  if (!pool) return [...byToken.values()].find((a) => a.username === username) ?? null;
  const { rows } = await pool.query('SELECT * FROM accounts WHERE username = $1', [username]);
  return rows[0] ? remember(fromRow(rows[0])) : null;
}

export async function saveAccount(a: Account): Promise<void> {
  if (!pool) return;
  await pool.query(
    `INSERT INTO accounts (id, token, username, pass_hash, char) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (id) DO UPDATE SET token = $2, username = $3, pass_hash = $4, char = $5`,
    [a.id, a.token, a.username, a.passHash, JSON.stringify(a.char)],
  );
}

const newToken = () => randomBytes(32).toString('hex');

export async function createGuest(): Promise<Account> {
  const acc: Account = {
    id: randomUUID(),
    token: newToken(),
    username: null,
    passHash: null,
    char: newCharacter(`Hunter${Math.floor(1000 + Math.random() * 9000)}`),
  };
  byToken.set(acc.token, acc);
  await saveAccount(acc);
  return acc;
}

function hashPassword(password: string, salt = randomBytes(16).toString('hex')): string {
  return `${salt}:${scryptSync(password, salt, 32).toString('hex')}`;
}

function passwordMatches(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(Buffer.from(hash, 'hex'), scryptSync(password, salt, 32));
}

export class AuthError extends Error {}

function checkCredentials(username: unknown, password: unknown): asserts username is string {
  if (typeof username !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(username)) throw new AuthError('ชื่อผู้ใช้ต้องเป็น a-z, 0-9, _ ยาว 3-16 ตัว');
  if (typeof password !== 'string' || password.length < 6 || password.length > 72) throw new AuthError('รหัสผ่านต้องยาว 6-72 ตัว');
}

/** Turns a guest account into a named one, keeping its character. */
export async function register(token: unknown, username: unknown, password: unknown): Promise<Account> {
  checkCredentials(username, password);
  const acc = await accountByToken(token);
  if (!acc) throw new AuthError('ไม่พบบัญชีทดลอง');
  if (acc.username) throw new AuthError('บัญชีนี้ผูกชื่อผู้ใช้แล้ว');
  if (await accountByUsername(username)) throw new AuthError('ชื่อผู้ใช้นี้ถูกใช้แล้ว');
  acc.username = username;
  acc.passHash = hashPassword(password as string);
  acc.char.name = username;
  await saveAccount(acc);
  return acc;
}

export async function login(username: unknown, password: unknown): Promise<Account> {
  checkCredentials(username, password);
  const acc = await accountByUsername(username);
  if (!acc?.passHash || !passwordMatches(password as string, acc.passHash)) throw new AuthError('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
  return acc;
}
