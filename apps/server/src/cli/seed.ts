import { config } from '../config';
import { openDb } from '../db/client';
import { seedDatabase } from '../db/seed';

const db = openDb(config.databasePath);
const summary = seedDatabase(db, Date.now());
console.log(JSON.stringify({ msg: 'seeded', ...summary, db: db.path }, null, 2));
db.close();
