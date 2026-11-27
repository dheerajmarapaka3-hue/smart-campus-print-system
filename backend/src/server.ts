import { loadEnv } from './config/env.js';
import { openDatabase, runMigrations } from './db/database.js';
import { seedInitialData } from './db/seed.js';
import { createApp } from './app.js';
import { runMaintenancePass } from './jobs/maintenanceJobs.js';

const env = loadEnv();
const db = openDatabase(env.databasePath);
runMigrations(db);
seedInitialData(db, { seedDemoAccounts: env.seedDemoAccounts && env.nodeEnv !== 'production' });

const { app, notifications } = createApp(db, env);

// Periodic maintenance: expire unpaid accepted orders & purge expired private files every 15 minutes
const maintenanceInterval = setInterval(() => {
  try {
    runMaintenancePass(db, env, notifications);
  } catch (err) {
    console.error('[Maintenance Job Error]', err);
  }
}, 15 * 60 * 1000);
maintenanceInterval.unref();

app.listen(env.port, () => {
  console.log(`HITAM Smart Campus Print API running on http://localhost:${env.port}`);
  console.log(`Payment Mode: ${env.paymentGateway.toUpperCase()} | Database: ${env.databasePath}`);
});

