import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true',
  max: 5,
  connectionTimeoutMillis: 2000,
});

export async function initializeDatabase(): Promise<void> {
  const schema = fs.readFileSync(path.resolve(process.cwd(), 'db', 'schema.sql'), 'utf8');
  await pool.query(schema);
}

export async function pingDatabase(): Promise<void> {
  await pool.query('SELECT 1');
}
