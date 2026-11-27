import { loadEnv } from './config/env.js';
import { createDbClient } from './db/database.js';
import { seedInitialData } from './db/seed.js';
import { createStorageProvider } from './storage/storageProvider.js';
import { createApp } from './app.js';
import { runMaintenancePass } from './jobs/maintenanceJobs.js';

async function bootstrap() {
  const env = loadEnv();
  const db = createDbClient({
    databaseUrl: env.databaseUrl,
    databaseSsl: env.databaseSsl,
    databasePath: env.databasePath,
  });

  await db.runMigrations();
  await seedInitialData(db, {
    seedDemoAccounts: env.seedDemoAccounts && env.nodeEnv !== 'production',
    bootstrapAdminEmail: env.bootstrapAdminEmail,
    bootstrapAdminPassword: env.bootstrapAdminPassword,
    bootstrapShopkeeperEmail: env.bootstrapShopkeeperEmail,
    bootstrapShopkeeperPassword: env.bootstrapShopkeeperPassword,
  });

  const storageProvider = createStorageProvider(env);
  const { app, notifications } = createApp(db, env, storageProvider);

  const maintenanceInterval = setInterval(() => {
    void runMaintenancePass(db, storageProvider, notifications).catch((err) => {
      console.error('[Maintenance Job Error]', err);
    });
  }, 15 * 60 * 1000);
  maintenanceInterval.unref();

  app.listen(env.port, '0.0.0.0', () => {
    console.log(
      `HITAM Smart Campus Print API listening on http://0.0.0.0:${env.port} (process.env.PORT=${process.env.PORT ?? 'unset'})`
    );
    console.log(
      `Env: ${env.nodeEnv} | DB: ${db.dialect.toUpperCase()} | Storage: ${storageProvider.kind.toUpperCase()} | Payment: ${env.paymentGateway.toUpperCase()}`
    );
  });
}

bootstrap().catch((err) => {
  console.error('[Fatal Boot Error]', err);
  process.exit(1);
});
